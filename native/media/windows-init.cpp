#include <windows.h>
#include <cstdlib>
#include <node_api.h>

// This module must not link mpv or FFmpeg. GGML reads getenv() during DLL
// initialization, before any code inside view-media.node can run. Setting
// process.env alone updates Win32 but not UCRT's cached environment.
NAPI_MODULE_INIT() {
    if (_putenv_s("GGML_NO_BACKTRACE", "1") != 0) {
        const auto fail = reinterpret_cast<decltype(&napi_throw_error)>(
            GetProcAddress(GetModuleHandleW(nullptr), "napi_throw_error"));
        fail(env, "ERR_MEDIA_ENV", "Cannot prepare the media runtime");
        return nullptr;
    }
    return exports;
}
