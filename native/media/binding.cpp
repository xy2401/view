#include "media.h"
#include <mpv/client.h>
extern "C" {
#include <libavutil/avutil.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
}
#include <node_api.h>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
// Resolve the host's stable Node-API from the running executable on Windows.
// This also works after Electron is renamed, without a node.exe import library.
namespace api {
#ifdef _WIN32
#define BIND(name) const auto name = reinterpret_cast<decltype(&::name)>(GetProcAddress(GetModuleHandleW(nullptr), #name))
#else
#define BIND(name) using ::name
#endif
BIND(napi_get_cb_info);
BIND(napi_get_value_double);
BIND(napi_get_value_string_utf8);
BIND(napi_set_named_property);
BIND(napi_create_object);
BIND(napi_create_string_utf8);
BIND(napi_create_double);
BIND(napi_create_arraybuffer);
BIND(napi_create_array_with_length);
BIND(napi_set_element);
BIND(napi_get_boolean);
BIND(napi_create_function);
BIND(napi_throw_error);
BIND(napi_get_undefined);
BIND(napi_set_instance_data);
BIND(napi_get_instance_data);
#undef BIND
}

namespace {
struct State {
    std::unique_ptr<Player> player;
    std::shared_ptr<ArchiveCursor> cursor;
};
void ok(napi_status status) {
    if (status != napi_ok) throw std::runtime_error("Node-API: invalid argument or allocation failure");
}
struct Call {
    napi_env env;
    napi_value args[7]{};
    State* state;
    Call(napi_env env, napi_callback_info info) : env(env) {
        size_t count = 7;
        ok(api::napi_get_cb_info(env, info, &count, args, nullptr, nullptr));
        void* data;
        ok(api::napi_get_instance_data(env, &data));
        state = static_cast<State*>(data);
    }
    double number(int i) {
        double n;
        ok(api::napi_get_value_double(env, args[i], &n));
        if (!std::isfinite(n)) throw std::runtime_error("Invalid number");
        return n;
    }
    int64_t integer(int i, int64_t max) {
        double n = number(i);
        if (n < 0 || n > max || n != std::floor(n)) throw std::runtime_error("Invalid integer");
        return static_cast<int64_t>(n);
    }
    Source source() {
        constexpr int64_t limit = 9007199254740991;
        auto base = integer(1, limit);
        auto length = integer(2, limit - base);
        if (!length) throw std::runtime_error("Empty source");
        return {int(integer(0, INT32_MAX)), base, length};
    }
    Player& player() {
        if (!state->player) throw std::runtime_error("Closed player");
        return *state->player;
    }
    napi_value js(double n) {
        napi_value value;
        ok(api::napi_create_double(env, n, &value));
        return value;
    }
    napi_value text(const char* s) {
        napi_value value;
        ok(api::napi_create_string_utf8(env, s, NAPI_AUTO_LENGTH, &value));
        return value;
    }
    napi_value boolean(bool b) {
        napi_value value;
        ok(api::napi_get_boolean(env, b, &value));
        return value;
    }
    napi_value buffer(const std::vector<uint8_t>& data) {
        void* bytes;
        napi_value value;
        ok(api::napi_create_arraybuffer(env, data.size(), &bytes, &value));
        if (!data.empty()) std::memcpy(bytes, data.data(), data.size());
        return value;
    }
    napi_value result(const Frame& frame) {
        napi_value obj;
        ok(api::napi_create_object(env, &obj));
        auto put = [&](const char* name, napi_value v) { ok(api::napi_set_named_property(env, obj, name, v)); };
        put("duration", js(frame.duration));
        put("time", js(frame.time));
        put("width", js(frame.width));
        put("height", js(frame.height));
        put("sourceWidth", js(frame.sourceWidth));
        put("sourceHeight", js(frame.sourceHeight));
        put("loaded", boolean(frame.loaded));
        put("ended", boolean(frame.ended));
        put("rotation", js(frame.rotation));
        if (!frame.codec.empty()) put("codec", text(frame.codec.c_str()));
        if (!frame.hwdec.empty()) put("hwdec", text(frame.hwdec.c_str()));
        if (!frame.pixels.empty()) put("pixels", buffer(frame.pixels));
        return obj;
    }
};

enum class Operation { version, frame, archiveItems, archiveRead, archiveReset, open, set, poll, close };
template<Operation op>
napi_value invoke(napi_env env, napi_callback_info info) {
    try {
        Call c(env, info);
        if constexpr (op == Operation::version) {
            if (avcodec_version() >> 16 != LIBAVCODEC_VERSION_MAJOR ||
                avformat_version() >> 16 != LIBAVFORMAT_VERSION_MAJOR ||
                mpv_client_api_version() >> 16 != MPV_CLIENT_API_VERSION >> 16)
                throw std::runtime_error("Incompatible media ABI");
            return c.text(av_version_info());
        } else if constexpr (op == Operation::frame) {
            int edge = int(c.integer(3, 2048));
            if (edge < 1) throw std::runtime_error("Invalid size");
            return c.result(capture(c.source(), edge));
        } else if constexpr (op == Operation::archiveItems) {
            const auto index = archiveItems(c.source());
            napi_value result, items;
            ok(api::napi_create_object(env, &result));
            ok(api::napi_set_named_property(env, result, "format", c.text(index.format.c_str())));
            ok(api::napi_create_array_with_length(env, index.items.size(), &items));
            for (size_t i = 0; i < index.items.size(); ++i) {
                const auto& item = index.items[i];
                napi_value value;
                ok(api::napi_create_object(env, &value));
                auto put = [&](const char* key, napi_value v) { ok(api::napi_set_named_property(env, value, key, v)); };
                put("filename", c.text(item.path.c_str()));
                put("ordinal", c.js(item.ordinal));
                put("directory", c.boolean(item.directory));
                put("uncompressedSize", c.js(item.size));
                put("encrypted", c.boolean(item.encrypted));
                ok(api::napi_set_element(env, items, i, value));
            }
            ok(api::napi_set_named_property(env, result, "items", items));
            return result;
        } else if constexpr (op == Operation::archiveRead) {
            return c.buffer(archiveRead(c.state->cursor, c.source(), c.integer(3, 9007199254740991),
                                        int(c.integer(4, 9999)), int(c.integer(5, 64 * 1024 * 1024))));
        } else if constexpr (op == Operation::archiveReset) {
            c.state->cursor.reset();
        } else if constexpr (op == Operation::open) {
            c.state->player.reset();
            c.state->player = openPlayer(c.source(), c.integer(3, 1), c.integer(4, 1),
                                         c.integer(5, 1), c.integer(6, 1));
        } else if constexpr (op == Operation::set) {
            char name[16];
            ok(api::napi_get_value_string_utf8(env, c.args[0], name, sizeof(name), nullptr));
            c.player().set(name, c.number(1));
        } else if constexpr (op == Operation::poll) {
            return c.result(c.player().poll(int(c.integer(0, 4096)), int(c.integer(1, 4096))));
        } else if constexpr (op == Operation::close) c.state->player.reset();
        napi_value v;
        ok(api::napi_get_undefined(env, &v));
        return v;
    } catch (const std::exception& e) {
        api::napi_throw_error(env, nullptr, e.what());
        return nullptr;
    }
}
}

NAPI_MODULE_INIT() {
#ifdef _WIN32
    // Keep the module and its imports loaded until process exit. The last
    // worker can go away while the shared C++ runtime is still alive.
    static const bool resident = [] {
        HMODULE self = nullptr;
        return GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS |
                                  GET_MODULE_HANDLE_EX_FLAG_PIN,
                                  reinterpret_cast<LPCWSTR>(&ok), &self) != 0;
    }();
    const auto* disabled = std::getenv("GGML_NO_BACKTRACE");
    if (!resident || !disabled || std::strcmp(disabled, "1") != 0) {
        api::napi_throw_error(env, "ERR_MEDIA_INIT", "Media runtime was not prepared");
        return nullptr;
    }
#endif
    auto destroy = [](napi_env, void* p, void*) { delete static_cast<State*>(p); };
    api::napi_set_instance_data(env, new State, destroy, nullptr);
    auto expose = [&](const char* name, napi_callback f) {
        napi_value v;
        api::napi_create_function(env, name, NAPI_AUTO_LENGTH, f, nullptr, &v);
        api::napi_set_named_property(env, exports, name, v);
    };
    expose("version", invoke<Operation::version>);
    expose("capture", invoke<Operation::frame>);
    expose("archiveItems", invoke<Operation::archiveItems>);
    expose("archiveRead", invoke<Operation::archiveRead>);
    expose("archiveReset", invoke<Operation::archiveReset>);
    expose("open", invoke<Operation::open>);
    expose("set", invoke<Operation::set>);
    expose("poll", invoke<Operation::poll>);
    expose("close", invoke<Operation::close>);
    return exports;
}
