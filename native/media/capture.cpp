#include "media.h"
#include <chrono>
#include <cmath>
#include <cstring>
#include <memory>
extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/display.h>
#include <libavutil/imgutils.h>
#include <libswscale/swscale.h>
}

namespace {
using Clock = std::chrono::steady_clock;
struct Decoder {
    Source input;
    Clock::time_point deadline = Clock::now() + std::chrono::seconds(10);
    AVIOContext* io = nullptr;
    AVFormatContext* format = avformat_alloc_context();
    AVCodecContext* codec = nullptr;
    AVFrame* frame = av_frame_alloc();
    AVPacket* packet = av_packet_alloc();

    ~Decoder() {
        av_packet_free(&packet);
        av_frame_free(&frame);
        avcodec_free_context(&codec);
        avformat_close_input(&format);
        if (io) av_freep(&io->buffer);
        avio_context_free(&io);
    }
    static int expired(void* ptr) {
        return Clock::now() >= static_cast<Decoder*>(ptr)->deadline;
    }
    static int read(void* ptr, uint8_t* data, int size) {
        if (expired(ptr)) return AVERROR_EXIT;
        int n = static_cast<Decoder*>(ptr)->input.read(data, size);
        return n < 0 ? AVERROR(EIO) : n ? n : AVERROR_EOF;
    }
    static int64_t seek(void* ptr, int64_t offset, int whence) {
        auto& file = static_cast<Decoder*>(ptr)->input;
        whence &= ~AVSEEK_FORCE;
        if (whence == AVSEEK_SIZE) return file.size;
        int64_t base;
        if (whence == SEEK_SET) base = 0;
        else if (whence == SEEK_CUR) base = file.pos;
        else if (whence == SEEK_END) base = file.size;
        else return AVERROR(EINVAL);
        if (offset < -base || offset > file.size - base) return AVERROR(EINVAL);
        return file.seek(base + offset);
    }
    AVStream* open() {
        if (!format || !frame || !packet) throw std::bad_alloc();
        constexpr int block = 65536;
        auto* data = static_cast<uint8_t*>(av_malloc(block));
        if (!data) throw std::bad_alloc();
        io = avio_alloc_context(data, block, 0, this, read, nullptr, seek);
        if (!io) { av_free(data); throw std::bad_alloc(); }
        format->pb = io;
        format->flags |= AVFMT_FLAG_CUSTOM_IO;
        format->interrupt_callback = { expired, this };
        format->io_open = [](AVFormatContext*, AVIOContext**, const char*, int, AVDictionary**) {
            return AVERROR(EACCES);
        };
        AVDictionary* options = nullptr;
        av_dict_set(&options, "protocol_whitelist", "view-deny", 0);
        av_dict_set(&options, "format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,flv,ogg,mpeg,mpegts,mpegvideo", 0);
        int status = avformat_open_input(&format, nullptr, nullptr, &options);
        av_dict_free(&options);
        if (status < 0 || avformat_find_stream_info(format, nullptr) < 0)
            throw std::runtime_error("Unsupported video container");
        const AVCodec* decoder = nullptr;
        int index = av_find_best_stream(format, AVMEDIA_TYPE_VIDEO, -1, -1, &decoder, 0);
        if (index < 0 || !decoder) throw std::runtime_error("No video stream");
        auto* stream = format->streams[index];
        codec = avcodec_alloc_context3(decoder);
        if (!codec || avcodec_parameters_to_context(codec, stream->codecpar) < 0)
            throw std::runtime_error("Cannot create decoder");
        codec->thread_count = 2;
        codec->max_pixels = 128000000;
        if (avcodec_open2(codec, decoder, nullptr) < 0) throw std::runtime_error("Cannot open codec");
        return stream;
    }

    void scale(Frame& result, int edge) {
        int w = frame->width, h = frame->height;
        if (w <= 0 || h <= 0) throw std::runtime_error("Invalid frame");
        auto sar = frame->sample_aspect_ratio;
        double aspect = static_cast<double>(w) / h;
        if (sar.num > 0 && sar.den > 0) aspect *= av_q2d(sar);
        double height = std::min<double>({double(edge), double(h), edge / aspect});
        int tw = std::clamp(int(std::round(height * aspect)), 1, edge);
        int th = std::clamp(int(std::round(height)), 1, edge);
        std::unique_ptr<SwsContext, decltype(&sws_freeContext)> scaler(
            sws_getContext(w, h, AVPixelFormat(frame->format), tw, th, AV_PIX_FMT_RGB24,
                           SWS_BILINEAR, nullptr, nullptr, nullptr), sws_freeContext);
        if (!scaler) throw std::runtime_error("Unsupported pixel format");
        int stride[] = {(tw * 3 + 63) & ~63, 0, 0, 0};
        std::vector<uint8_t> rgb(stride[0] * th + 64);
        uint8_t* dst[] = {rgb.data(), nullptr, nullptr, nullptr};
        if (sws_scale(scaler.get(), frame->data, frame->linesize, 0, h, dst, stride) != th)
            throw std::runtime_error("Cannot resize video frame");
        result.width = tw;
        result.height = th;
        result.pixels.resize(tw * th * 3);
        for (int row = 0; row < th; ++row)
            std::memcpy(result.pixels.data() + row * tw * 3, rgb.data() + row * stride[0], tw * 3);
    }
};
}

Frame capture(Source input, int edge) {
    Decoder d{input};
    auto* stream = d.open();
    Frame out;
    out.codec = avcodec_get_name(stream->codecpar->codec_id);
    out.sourceWidth = stream->codecpar->width;
    out.sourceHeight = stream->codecpar->height;
#if LIBAVFORMAT_VERSION_MAJOR >= 61
    const auto* matrix = av_packet_side_data_get(stream->codecpar->coded_side_data,
        stream->codecpar->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
    auto* display = matrix ? matrix->data : nullptr;
#else
    auto* display = av_stream_get_side_data(stream, AV_PKT_DATA_DISPLAYMATRIX, nullptr);
#endif
    if (display) {
        double angle = -av_display_rotation_get(reinterpret_cast<const int32_t*>(display));
        if (std::isfinite(angle)) out.rotation = (static_cast<int>(std::round(angle / 90)) * 90 + 360) % 360;
    }
    if (d.format->duration > 0) out.duration = double(d.format->duration) / AV_TIME_BASE;
    else if (stream->duration > 0) out.duration = stream->duration * av_q2d(stream->time_base);
    auto start = stream->start_time == AV_NOPTS_VALUE ? 0 : stream->start_time;
    auto target = av_rescale_q(static_cast<int64_t>(std::min(3., out.duration / 10) * AV_TIME_BASE),
                               AVRational{1, AV_TIME_BASE}, stream->time_base);
    if (target > 0 && start <= INT64_MAX - target &&
        av_seek_frame(d.format, stream->index, start + target, AVSEEK_FLAG_BACKWARD) >= 0)
        avcodec_flush_buffers(d.codec);
    else target = 0;
    // Keep one fallback for short, damaged or sparsely indexed clips. Drain
    // delayed B-frames at EOF. A seek points at a keyframe before the target.
    bool draining = false;
    int decoded = 0;
    while (!Decoder::expired(&d) && decoded < 300) {
        int status = avcodec_receive_frame(d.codec, d.frame);
        if (status == 0) {
            ++decoded;
            auto pts = d.frame->best_effort_timestamp;
            bool ready = !target || pts == AV_NOPTS_VALUE || pts >= start + target;
            if (decoded == 1 || ready) d.scale(out, edge);
            if (ready) break;
            continue;
        }
        if (status != AVERROR(EAGAIN) || draining) break;
        if (av_read_frame(d.format, d.packet) < 0) {
            draining = true;
            avcodec_send_packet(d.codec, nullptr);
        } else {
            if (d.packet->stream_index == stream->index) avcodec_send_packet(d.codec, d.packet);
            av_packet_unref(d.packet);
        }
    }
    if (out.pixels.empty()) throw std::runtime_error("No decodable video frame");
    return out;
}
