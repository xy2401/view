#include "media.h"
#include <archive.h>
#include <archive_entry.h>
#include <chrono>
#include <cstdio>
#ifndef _WIN32
#include <locale.h>
#ifdef __APPLE__
#include <xlocale.h>
#endif
#endif

namespace {
using Clock = std::chrono::steady_clock;
constexpr int MiB = 1024 * 1024;
constexpr int maxItems = 10000;

#ifndef _WIN32
// Node's workers can inherit the C locale even under a UTF-8 desktop.
// libarchive converts UTF-16 7z paths while reading each header. Use a
// thread-local locale for the lifetime of this reader, never setlocale().
struct ArchiveLocale {
    locale_t utf8 = newlocale(LC_CTYPE_MASK, "C.UTF-8", nullptr);
    locale_t previous = nullptr;
    ArchiveLocale() {
        if (!utf8) utf8 = newlocale(LC_CTYPE_MASK, "en_US.UTF-8", nullptr);
        if (utf8) previous = uselocale(utf8);
    }
    ~ArchiveLocale() {
        if (previous) uselocale(previous);
        if (utf8) freelocale(utf8);
    }
};
#endif

// libarchive can seek directly to the 7z index and skip stored RAR data.
// Limit each operation in time, not by archive size. Solid blocks may require decoding
// intervening entries even if we only ask for a single image.
struct Reader {
    Source source;
    static constexpr auto timeout = std::chrono::seconds(15);
    Clock::time_point deadline = Clock::now() + timeout;
    uint8_t block[64 * 1024];
    std::unique_ptr<archive, decltype(&archive_read_free)> handle{archive_read_new(), archive_read_free};

    static la_ssize_t read(archive*, void* opaque, const void** out) {
        auto& r = *static_cast<Reader*>(opaque);
        if (Clock::now() > r.deadline) return -1;
        *out = r.block;
        return r.source.read(r.block, sizeof(r.block));
    }
    static la_int64_t skip(archive*, void* opaque, la_int64_t count) {
        auto& s = static_cast<Reader*>(opaque)->source;
        if (count <= 0) return 0;
        auto n = std::min<int64_t>(s.size - s.pos, count);
        s.pos += n;
        return n;
    }
    static la_int64_t seek(archive*, void* opaque, la_int64_t offset, int origin) {
        auto& s = static_cast<Reader*>(opaque)->source;
        int64_t start = origin == SEEK_SET ? 0 : origin == SEEK_CUR ? s.pos : origin == SEEK_END ? s.size : -1;
        if (start < 0 || offset < -start || offset > s.size - start) return ARCHIVE_FATAL;
        return s.seek(start + offset);
    }
    explicit Reader(Source input) : source(input) {
        auto* a = handle.get();
        if (!a) throw std::bad_alloc();
        archive_read_support_filter_none(a);
        archive_read_support_format_7zip(a);
        archive_read_support_format_rar(a);
        archive_read_support_format_rar5(a);
        archive_read_set_seek_callback(a, seek);
        if (archive_read_open2(a, this, nullptr, read, skip, nullptr) != ARCHIVE_OK)
            throw std::runtime_error("Cannot open archive");
    }
    archive_entry* next() {
        if (Clock::now() > deadline) throw std::runtime_error("Archive read timed out");
        archive_entry* entry = nullptr;
        auto result = archive_read_next_header(handle.get(), &entry);
        if (result == ARCHIVE_EOF) return nullptr;
        if ((result != ARCHIVE_OK && result != ARCHIVE_WARN) || !entry)
            throw std::runtime_error("Invalid archive header");
        return entry;
    }
};

bool regular(archive_entry* entry) {
    return archive_entry_filetype(entry) == AE_IFREG && !archive_entry_hardlink(entry) &&
           !archive_entry_symlink(entry) && archive_entry_size_is_set(entry);
}
}

ArchiveIndex archiveItems(Source input) {
#ifndef _WIN32
    ArchiveLocale locale;
#endif
    Reader reader(input);
    ArchiveIndex index;
    size_t bytes = 0;
    for (int ordinal = 0; auto* entry = reader.next(); ++ordinal) {
        if (ordinal >= maxItems) throw std::runtime_error("压缩包内条目超过 10,000 个");
        const bool directory = archive_entry_filetype(entry) == AE_IFDIR;
        if (!directory && !regular(entry)) continue;
        const char* name = archive_entry_pathname_utf8(entry);
        if (!name) name = archive_entry_pathname(entry);
        if (!name) throw std::runtime_error("压缩包文件名编码无效");
        const auto length = std::char_traits<char>::length(name);
        if (length > 4096 || (bytes += length) > 4 * MiB) throw std::runtime_error("压缩包目录过大");
        index.items.push_back({name, ordinal, directory ? 0 : archive_entry_size(entry),
                               directory, archive_entry_is_encrypted(entry) != 0});
    }
    switch (archive_format(reader.handle.get())) {
        case ARCHIVE_FORMAT_7ZIP: index.format = "7z"; break;
        case ARCHIVE_FORMAT_RAR: index.format = "RAR"; break;
        case ARCHIVE_FORMAT_RAR_V5: index.format = "RAR 5"; break;
        default: throw std::runtime_error("压缩包格式不支持");
    }
    return index;
}

// One cursor per worker lets consecutive pages continue inside a solid block.
// A fresh grant supplies the descriptor for each call. The retained decoder
// has no usable file descriptor between calls, including after cancellation.
struct ArchiveCursor {
    int64_t version;
    int ordinal = -1;
    Reader reader;
    ArchiveCursor(Source input, int64_t version) : version(version), reader(input) {}
};

std::vector<uint8_t> archiveRead(std::shared_ptr<ArchiveCursor>& cursor, Source input,
                                 int64_t version, int ordinal, int length) {
#ifndef _WIN32
    ArchiveLocale locale;
#endif
    auto current = std::move(cursor); // Discard a failed or incomplete decoder.
    if (!current || current->version != version || current->ordinal >= ordinal ||
        current->reader.source.size != input.size || current->reader.source.base != input.base) {
        current.reset();
        current = std::make_shared<ArchiveCursor>(input, version);
    }
    Reader& reader = current->reader;
    reader.source.fd = input.fd;
    reader.deadline = Clock::now() + Reader::timeout;
    archive_entry* entry = nullptr;
    while (current->ordinal < ordinal) {
        entry = reader.next();
        if (!entry) throw std::runtime_error("压缩包内没有此文件");
        ++current->ordinal;
    }
    if (!entry || !regular(entry) || archive_entry_is_encrypted(entry) || archive_entry_size(entry) != length)
        throw std::runtime_error("压缩包条目无效");
    std::vector<uint8_t> data(static_cast<size_t>(length));
    size_t offset = 0;
    while (offset < data.size()) {
        if (Clock::now() > reader.deadline) throw std::runtime_error("压缩包读取超时");
        const auto n = archive_read_data(reader.handle.get(), data.data() + offset,
                                         std::min<size_t>(data.size() - offset, 64 * 1024));
        if (n <= 0) throw std::runtime_error("压缩包内文件不完整");
        offset += n;
    }
    uint8_t extra;
    if (archive_read_data(reader.handle.get(), &extra, 1) != 0)
        throw std::runtime_error("压缩包文件校验失败");
    reader.source.fd = -1;
    cursor = std::move(current);
    return data;
}
