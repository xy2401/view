#pragma once
#include <algorithm>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>
#include <memory>
#ifdef _WIN32
#include <windows.h>
#else
#include <unistd.h>
#include <cerrno>
#endif

// Both decoders receive only the application's open, read-only descriptor and
// a verified byte range. Never open a secondary file named by a media stream.
struct Source {
    int fd;
    int64_t base, size, pos = 0;
    int read(void* data, int bytes) {
        if (pos >= size) return 0;
        bytes = static_cast<int>(std::min<int64_t>(bytes, size - pos));
        int64_t offset = base + pos;
#ifdef _WIN32
        OVERLAPPED at{};
        at.Offset = static_cast<DWORD>(offset);
        at.OffsetHigh = static_cast<DWORD>(offset >> 32);
        DWORD count = 0;
        // Node owns the descriptor table, which can differ from this DLL's CRT.
        static const auto getHandle = reinterpret_cast<HANDLE (*)(int)>(
            GetProcAddress(GetModuleHandleW(nullptr), "uv_get_osfhandle"));
        if (!getHandle) return -1;
        auto handle = getHandle(fd);
        if (!ReadFile(handle, data, bytes, &count, &at)) {
            if (GetLastError() != ERROR_IO_PENDING ||
                !GetOverlappedResult(handle, &at, &count, TRUE)) return -1;
        }
#else
        ssize_t count;
        do { count = pread(fd, data, bytes, offset); } while (count < 0 && errno == EINTR);
        if (count < 0) return -1;
#endif
        pos += count;
        return static_cast<int>(count);
    }
    int64_t seek(int64_t next) {
        if (next < 0 || next > size) return -1;
        return pos = next;
    }
};

struct Frame {
    double time = 0, duration = 0;
    int width = 0, height = 0, rotation = 0;
    int sourceWidth = 0, sourceHeight = 0;
    bool loaded = false, ended = false;
    std::string codec, hwdec;
    std::vector<uint8_t> pixels;
};

Frame capture(Source input, int edge);
struct ArchiveItem {
    std::string path;
    int ordinal;
    int64_t size;
    bool directory, encrypted;
};
struct ArchiveIndex {
    std::string format;
    std::vector<ArchiveItem> items;
};
struct ArchiveCursor;
ArchiveIndex archiveItems(Source input);
std::vector<uint8_t> archiveRead(std::shared_ptr<ArchiveCursor>& cursor, Source input,
                                 int64_t version, int ordinal, int length);
class Player {
public:
    virtual ~Player() = default;
    virtual Frame poll(int width, int height) = 0;
    virtual void set(const std::string& key, double value) = 0;
};
std::unique_ptr<Player> openPlayer(Source input, bool audio, bool muted, bool silent, bool hardware);
