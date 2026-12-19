#include "media.h"
#include <atomic>
#include <cmath>
#include <cstring>
#include <memory>
#include <mpv/client.h>
#include <mpv/render.h>
#include <mpv/stream_cb.h>

namespace {
void check(int status) {
    if (status < 0) throw std::runtime_error(mpv_error_string(status));
}

int openStream(void* source, char* url, mpv_stream_cb_info* stream) {
    if (std::strcmp(url, "viewsource://media") != 0) return MPV_ERROR_LOADING_FAILED;
    // Reopening a source must not share a cursor with the previous demuxer.
    auto* cursor = new (std::nothrow) Source(*static_cast<Source*>(source));
    if (!cursor) return MPV_ERROR_NOMEM;
    stream->cookie = cursor;
    stream->read_fn = [](void* p, char* buf, uint64_t bytes) -> int64_t {
        return static_cast<Source*>(p)->read(buf, static_cast<int>(std::min<uint64_t>(bytes, 1 << 20)));
    };
    stream->seek_fn = [](void* p, int64_t offset) { return static_cast<Source*>(p)->seek(offset); };
    stream->size_fn = [](void* p) { return static_cast<Source*>(p)->size; };
    stream->close_fn = [](void* p) { delete static_cast<Source*>(p); };
    return 0;
}

class Mpv final : public Player {
    Source input;
    mpv_handle* ctx = mpv_create();
    mpv_render_context* renderer = nullptr;
    std::atomic<bool> update{true};
    bool loaded = false, audioOnly = false;
    std::string hwdec;
    int width = 0, height = 0;

    double number(const char* name) const {
        double value = 0;
        if (mpv_get_property(ctx, name, MPV_FORMAT_DOUBLE, &value) < 0 || !std::isfinite(value)) return 0;
        return value;
    }
    bool flag(const char* name) const {
        int value = 0;
        return mpv_get_property(ctx, name, MPV_FORMAT_FLAG, &value) >= 0 && value;
    }
    void option(const char* name, const char* value) {
        if (mpv_set_option_string(ctx, name, value) < 0)
            throw std::runtime_error(std::string("Unsupported mpv option: ") + name);
    }
public:
    explicit Mpv(Source source) : input(source) {}
    ~Mpv() override {
        if (renderer) mpv_render_context_free(renderer);
        if (ctx) mpv_terminate_destroy(ctx);
    }

    void start(bool audio, bool muted, bool silent, bool hardware) {
        if (!ctx) throw std::runtime_error("Cannot initialize mpv");
        audioOnly = audio;
        option("config", "no");
        option("load-scripts", "no");
        option("ytdl", "no");
        option("terminal", "no");
        option("input-default-bindings", "no");
        option("input-vo-keyboard", "no");
        option("osc", "no");
        option("sub-auto", "no");
        option("audio-file-auto", "no");
        option("sid", "no");
        option("demuxer", "lavf");
        option("demuxer-lavf-o", "protocol_whitelist=view-deny");
        option("keep-open", "yes");
        option("pause", "yes");
        option("mute", muted ? "yes" : "no");
        option("vo", "libmpv");
        if (audio) option("vid", "no");
        // The software render target accepts CPU frames. Use an accelerated
        // decoder with copy-back where supported, otherwise libmpv decodes on CPU.
        option("hwdec", hardware ? "auto-copy" : "no");
        if (silent) option("ao", "null");
        check(mpv_initialize(ctx));
        check(mpv_stream_cb_add_ro(ctx, "viewsource", &input, openStream));
        if (!audio) {
            // auto-copy can select software, or fall back after playback has begun.
            // Only read the active decoder when it changes, not on every frame.
            check(mpv_observe_property(ctx, 3, "hwdec-current", MPV_FORMAT_NONE));
            mpv_render_param setup[] = {
                {MPV_RENDER_PARAM_API_TYPE, const_cast<char*>(MPV_RENDER_API_TYPE_SW)}, {}
            };
            check(mpv_render_context_create(&renderer, ctx, setup));
            mpv_render_context_set_update_callback(renderer, [](void* ptr) {
                static_cast<Mpv*>(ptr)->update.store(true);
            }, this);
        }
        const char* args[] = {"loadfile", "viewsource://media", nullptr};
        check(mpv_command_async(ctx, 1, args));
    }

    void set(const std::string& name, double value) override {
        if (name == "pause" || name == "mute") {
            int enabled = value != 0;
            check(mpv_set_property(ctx, name.c_str(), MPV_FORMAT_FLAG, &enabled));
        } else if (name == "seek" && value >= 0) {
            auto seconds = std::to_string(value);
            const char* args[] = {"seek", seconds.c_str(), "absolute+exact", nullptr};
            check(mpv_command_async(ctx, 2, args));
        } else if ((name == "volume" && value >= 0 && value <= 100) ||
                   (name == "speed" && value >= 0.25 && value <= 4)) {
            check(mpv_set_property(ctx, name.c_str(), MPV_FORMAT_DOUBLE, &value));
        } else throw std::runtime_error("Invalid playback control");
    }

    Frame poll(int w, int h) override {
        Frame out;
        for (;;) {
            auto* event = mpv_wait_event(ctx, 0);
            if (event->event_id == MPV_EVENT_NONE) break;
            if (event->event_id == MPV_EVENT_FILE_LOADED) loaded = true;
            if (event->event_id == MPV_EVENT_PROPERTY_CHANGE && event->reply_userdata == 3)
                hwdec.clear();
            if (event->event_id == MPV_EVENT_COMMAND_REPLY && event->reply_userdata == 1)
                check(event->error);
            if (event->event_id == MPV_EVENT_END_FILE) {
                auto* end = static_cast<mpv_event_end_file*>(event->data);
                if (end->reason != MPV_END_FILE_REASON_EOF) throw std::runtime_error("Playback failed");
                out.ended = true;
            }
        }
        out.loaded = loaded;
        bool dirty = renderer && update.exchange(false) &&
                     (mpv_render_context_update(renderer) & MPV_RENDER_UPDATE_FRAME);
        if (loaded) {
            out.time = number("time-pos");
            out.duration = number("duration");
            out.ended = out.ended || flag("eof-reached");
            if (!audioOnly) {
                out.sourceWidth = int(number("dwidth"));
                out.sourceHeight = int(number("dheight"));
                if (hwdec.empty() && out.sourceWidth > 0) {
                    if (char* current = mpv_get_property_string(ctx, "hwdec-current")) {
                        hwdec = current;
                        mpv_free(current);
                    }
                }
                out.hwdec = hwdec;
            }
        }
        if (renderer && out.sourceWidth > 0 && out.sourceHeight > 0 && w > 0 && h > 0) {
            // Request only visible pixels, including when the preview pane is resized.
            double scale = std::min({1., double(w)/out.sourceWidth, double(h)/out.sourceHeight});
            int dw = std::max(1, int(std::round(out.sourceWidth * scale)));
            int dh = std::max(1, int(std::round(out.sourceHeight * scale)));
            if (dirty || width != dw || height != dh) {
                out.width = width = dw;
                out.height = height = dh;
                out.pixels.resize(size_t(dw) * dh * 4);
                int dims[] = {dw, dh}, block = 0;
                size_t stride = size_t(dw) * 4;
                mpv_render_param params[] = {
                    {MPV_RENDER_PARAM_SW_SIZE, dims},
                    {MPV_RENDER_PARAM_SW_FORMAT, const_cast<char*>("rgb0")},
                    {MPV_RENDER_PARAM_SW_STRIDE, &stride},
                    {MPV_RENDER_PARAM_SW_POINTER, out.pixels.data()},
                    {MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, &block}, {}
                };
                check(mpv_render_context_render(renderer, params));
                for (size_t i = 3; i < out.pixels.size(); i += 4) out.pixels[i] = 255;
            }
        }
        return out;
    }
};
}

std::unique_ptr<Player> openPlayer(Source input, bool audio, bool muted, bool silent, bool hardware) {
    auto player = std::make_unique<Mpv>(input);
    player->start(audio, muted, silent, hardware);
    return player;
}
