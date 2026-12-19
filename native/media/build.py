"""Compile and stage a private host-native runtime. Run only on the build machine."""
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

here = Path(__file__).resolve().parent
root = here.parents[1]
arch = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64", "arm64": "arm64"}[platform.machine().lower()]
target = root / "dist" / "native" / (sys.platform + "-" + arch)
build = target / "build"
win = sys.platform == "win32"
mac = sys.platform == "darwin"


def output(*args):
    return subprocess.check_output(args, text=True, errors="replace").strip()


def run(*args):
    subprocess.run(args, check=True)


def copied(src, dest):
    if dest.exists():
        if digest(dest) != digest(src):
            raise RuntimeError(f"Conflicting libraries for {dest.name}")
    else:
        shutil.copyfile(src, dest)
        dest.chmod(0o755)


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def windows(addon, stage, prefix):
    # Only walk actual PE imports. Neither the MSYS runtime, mpv.exe nor
    # ffmpeg.exe is required in the downloaded application.
    todo = [addon]
    seen = set()
    system = Path(os.environ["SystemRoot"]) / "System32"
    while todo:
        binary = todo.pop()
        if binary.name.lower() in seen:
            continue
        seen.add(binary.name.lower())
        for name in re.findall(r"DLL Name:\s+(\S+)", output("objdump", "-p", binary)):
            # Windows supplies OpenGL. Shipping Mesa's replacement would also
            # load a private Gallium and LLVM into Electron.
            if name.lower() == "opengl32.dll":
                continue
            file = prefix / "bin" / name
            if file.is_file():
                copied(file, stage / name)
                todo.append(file)
            elif not ((system / name).exists() or name.lower().startswith(("api-ms-", "ext-ms-"))):
                raise RuntimeError("Unresolved DLL: " + name)
    licenses = prefix / "share" / "licenses"
    if licenses.is_dir():
        shutil.copytree(licenses, stage / "licenses", dirs_exist_ok=True, ignore=shutil.ignore_patterns("*.exe", "*.dll"))


def linux_helper(stage):
    # The V8 ABI of Electron differs from Node. The helper speaks a small
    # binary protocol and uses the same sharp package as the other hosts.
    version = "v24.22.3"
    sha256 = {
        "x64": "4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb",
        "arm64": "6e51a2ada00f0011cc266f65d98922b403d7ad88f809ca2aa615a5fe1ce6e86c",
    }[arch]
    folder = f"node-{version}-linux-{arch}"
    archive = build / (folder + ".tar.xz")
    if not archive.is_file() or digest(archive) != sha256:
        urllib.request.urlretrieve(f"https://nodejs.org/dist/{version}/{archive.name}", archive)
    if digest(archive) != sha256:
        raise RuntimeError("Invalid Node.js archive digest")
    with tarfile.open(archive) as contents:
        for name, dest in (("bin/node", "view-helper"), ("LICENSE", "licenses/Node.js")):
            with contents.extractfile(folder + "/" + name) as source, (stage / dest).open("wb") as f:
                shutil.copyfileobj(source, f)
    (stage / "view-helper").chmod(0o755)


def linux(addon, stage):
    # At link time the module has an inherited $ORIGIN RPATH. Retain only
    # the host glibc, loader, graphics drivers and system kernel interfaces.
    libs = output("ldd", addon)
    if "not found" in libs:
        raise RuntimeError(libs)
    for name, file in re.findall(r"^\s*(\S+) => (/\S+)", libs, re.M):
        if re.match(r"^lib(c|m|dl|pthread|rt|resolv|util|anl|mvec|nss_\w+)\.so\.", name):
            continue
        copied(Path(file), stage / name)
    # A distro library may have its own RUNPATH. Use the bundled peers first.
    for lib in stage.glob("*.so*"):
        if lib != addon and output("patchelf", "--print-rpath", lib):
            run("patchelf", "--force-rpath", "--set-rpath", "$ORIGIN", lib)
    # Debian/Ubuntu store distribution notices per package.
    docs = [Path("/usr/share/doc")]
    if os.environ.get("CMAKE_PREFIX_PATH"):
        docs.insert(0, Path(os.environ["CMAKE_PREFIX_PATH"]) / "share/doc")
    if shutil.which("dpkg-query"):
        packages = subprocess.run(["dpkg-query", "-S", *("*/" + lib.name for lib in stage.glob("lib*.so*"))],
                                  capture_output=True, text=True).stdout
        names = {line.split(":")[0] for line in packages.splitlines()}
    else:
        names = set()
    names.update(("libmpv2", "libmpv-dev", "ffmpeg", "libavcodec-dev", "libavformat-dev",
                  "libavutil-dev", "libswscale-dev", "libarchive-dev", "libarchive13t64"))
    for package in names:
        for doc in docs:
            license_file = doc / package / "copyright"
            if license_file.is_file():
                shutil.copyfile(license_file, stage / "licenses" / package)
                break
    linux_helper(stage)


def apple(addon, stage, prefixes):
    # Rewrite the whole non-system graph, including Homebrew Cellar paths.
    todo = [(addon, addon)]
    seen = set()
    sources = {}
    while todo:
        src, dest = todo.pop()
        if dest.name in seen:
            continue
        seen.add(dest.name)
        deps = output("otool", "-L", src).splitlines()[1:]
        flags = []
        if src != addon:
            deps = deps[1:]  # LC_ID_DYLIB
            flags += ["-id", "@loader_path/" + dest.name]
        for line in deps:
            old = line.strip().split(" (compatibility")[0]
            if old.startswith(("/System/", "/usr/lib/")):
                continue
            name = Path(old).name
            lib = Path(old.replace("@loader_path", str(src.parent)))
            if old.startswith("@rpath/"):
                if name.startswith("libswift"):
                    flags += ["-change", old, "/usr/lib/swift/" + name]
                    continue
                search = [src.parent, *(b / "lib" for b in prefixes)]
                for path in re.findall(r"cmd LC_RPATH\s+cmdsize \d+\s+path (.+?) \(offset", output("otool", "-l", src)):
                    search.append(Path(path.replace("@loader_path", str(src.parent))))
                lib = next((p / old[7:] for p in search if (p / old[7:]).is_file()), lib)
            if not lib.is_file():
                raise RuntimeError(f"Unresolved library {old} in {src}")
            if name in sources and sources[name] != lib.resolve() and digest(sources[name]) != digest(lib):
                raise RuntimeError(f"Conflicting macOS libraries for {name}")
            if name not in sources:
                sources[name] = lib.resolve()
                copied(lib, stage / name)
                todo.append((lib.resolve(), stage / name))
            flags += ["-change", old, "@loader_path/" + name]
        if flags:
            run("install_name_tool", *flags, dest)
        run("codesign", "--force", "--sign", "-", dest)
        if "Cellar" in src.parts:
            package = Path(*src.parts[:src.parts.index("Cellar") + 3])
            for notice in [*package.glob("LICENSE*"), *package.glob("COPYING*")]:
                if notice.is_file():
                    shutil.copyfile(notice, stage / "licenses" / (package.parent.name + "-" + notice.name))


def verify(stage):
    libs = [p.name.lower() for p in stage.iterdir() if p.is_file()]
    for family in ("mpv", "avcodec", "avutil", "avformat", "swscale", "swresample", "avfilter", "archive"):
        matches = [name for name in libs if re.match(r"^(lib)?" + family + r"[-.]", name)]
        if len(matches) != 1:
            raise RuntimeError(f"Expected one shared {family}, got {matches}")
    # Loading the addon alone is insufficient. Check that libmpv actually
    # imports the same FFmpeg libraries instead of embedding a static copy.
    mpv = next(p for p in stage.iterdir() if re.match(r"^(lib)?mpv[-.]", p.name))
    engine = stage / "view-media.node"
    for binary in (mpv, engine):
        if win:
            imports = output("objdump", "-p", binary)
        elif mac:
            imports = output("otool", "-L", binary)
        else:
            imports = output("patchelf", "--print-needed", binary)
        for family in ("avcodec", "avformat", "avutil"):
            match = next(name for name in libs if re.match(r"^(lib)?" + family + r"[-.]", name))
            if match not in imports.lower():
                raise RuntimeError(f"{binary.name} does not import {match}")


def main():
    prefixes = []
    if win:
        prefixes = [Path(os.environ.get("MINGW_PREFIX_NATIVE") or Path(shutil.which("g++")).parent.parent)]
    if mac:
        mpv = Path(output("brew", "--prefix", "mpv"))
        dependencies = output("otool", "-L", mpv / "lib/libmpv.dylib")
        ff = re.search(r"(/.+?)/lib/libavformat\.[\d.]+dylib", dependencies)
        ffmpeg = Path(ff[1]) if ff else Path(output("brew", "--prefix", "ffmpeg"))
        prefixes = [ffmpeg, mpv, Path(output("brew", "--prefix", "libarchive")), Path(output("brew", "--prefix"))]
    options = ["-DCMAKE_PREFIX_PATH=" + ";".join(map(str, prefixes))] if prefixes else []
    if win:
        options += ["-G", "Ninja", "-DCMAKE_CXX_COMPILER=g++"]
    if os.environ.get("VIEW_NODE_API_HEADERS"):
        options += ["-DFETCHCONTENT_SOURCE_DIR_NAPI=" + str(Path(os.environ["VIEW_NODE_API_HEADERS"]).resolve())]
    run("cmake", "-S", here, "-B", build, "-DCMAKE_BUILD_TYPE=Release", *options)
    run("cmake", "--build", build, "--config", "Release", "--parallel")
    with tempfile.TemporaryDirectory(dir=target) as temp:
        stage = Path(temp) / "media"
        stage.mkdir()
        shutil.copytree(here / "licenses", stage / "licenses")
        addon = stage / "view-media.node"
        copied(build / addon.name, addon)
        if win:
            copied(build / "view-media-init.node", stage / "view-media-init.node")
            windows(addon, stage, prefixes[0])
        elif mac:
            apple(addon, stage, prefixes)
        else:
            linux(addon, stage)
        verify(stage)
        shutil.copyfile(here / "NOTICE.md", stage / "NOTICE.md")
        files = {p.name: digest(p) for p in sorted(stage.iterdir()) if p.is_file()}
        (stage / "manifest.json").write_text(json.dumps(
            dict(platform=sys.platform, arch=arch, files=files), indent=2) + "\n", encoding="utf-8")
        previous = Path(temp) / "previous"
        if (target / "media").exists():
            (target / "media").rename(previous)
        try:
            stage.rename(target / "media")
        except OSError:
            if previous.exists():
                previous.rename(target / "media")
            raise
    print("Staged", len(files), "files in", target / "media")


if __name__ == "__main__":
    main()
