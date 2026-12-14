#!/usr/bin/env python3
"""Optional Chrome native messaging host. Expose only known microphone users."""
import ctypes as c
import json
import struct
import sys


APPS = {
    "us.zoom.xos": "Zoom", "zoom.exe": "Zoom",
    "com.microsoft.teams2": "Teams", "com.microsoft.teams": "Teams",
    "ms-teams.exe": "Teams", "teams.exe": "Teams",
    "msteams_8wekyb3d8bbwe": "Teams",
    "com.tinyspeck.slackmacgap": "Slack", "slack.exe": "Slack",
    "com.apple.facetime": "FaceTime", "com.apple.avconferenced": "FaceTime",
    "com.cisco.webexmeetingsapp": "Webex", "com.cisco.webex2": "Webex",
    "webex.exe": "Webex", "ciscocollabhost.exe": "Webex",
    "com.hnc.discord": "Discord", "discord.exe": "Discord",
}


def mac_inputs():
    audio = c.CDLL("/System/Library/Frameworks/CoreAudio.framework/CoreAudio")
    cf = c.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    cf.CFStringGetCString.argtypes = [c.c_void_p, c.c_char_p, c.c_long, c.c_uint32]
    cf.CFStringGetCString.restype = c.c_bool
    cf.CFRelease.argtypes = [c.c_void_p]

    def address(selector):
        return (c.c_uint32 * 3)(int.from_bytes(selector, "big"),
                               int.from_bytes(b"glob", "big"), 0)

    def read(obj, selector, value):
        size = c.c_uint32(c.sizeof(value))
        status = audio.AudioObjectGetPropertyData(
            obj, address(selector), 0, None, c.byref(size), c.byref(value))
        return status == 0

    size = c.c_uint32()
    if audio.AudioObjectGetPropertyDataSize(1, address(b"prs#"), 0, None, c.byref(size)):
        raise OSError("Core Audio process activity unavailable")
    processes = (c.c_uint32 * (size.value // 4))()
    if not read(1, b"prs#", processes):
        return
    for process in processes:
        running = c.c_uint32()
        if not read(process, b"piri", running) or not running.value:
            continue
        bundle = c.c_void_p()
        if read(process, b"pbid", bundle) and bundle.value:
            name = c.create_string_buffer(512)
            try:
                if cf.CFStringGetCString(bundle, name, len(name), 0x08000100):
                    yield name.value.decode("utf-8")
            finally:
                cf.CFRelease(bundle)


def windows_inputs():
    import winreg
    base = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone"
    for path in (base, base + r"\NonPackaged"):
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, path) as root:
                for i in range(winreg.QueryInfoKey(root)[0]):
                    try:
                        name = winreg.EnumKey(root, i)
                        with winreg.OpenKey(root, name) as app:
                            start = winreg.QueryValueEx(app, "LastUsedTimeStart")[0]
                            stop = winreg.QueryValueEx(app, "LastUsedTimeStop")[0]
                            if start and not stop:
                                yield name.split("#")[-1]
                    except OSError:
                        continue
        except FileNotFoundError:
            continue


def services(inputs):
    return sorted({APPS[name.lower()] for name in inputs if name.lower() in APPS})


def serve(reader, writer, inputs):
    while header := reader.read(4):
        if len(header) != 4 or struct.unpack("=I", header)[0] != 10:
            return
        if reader.read(10) != b'"presence"':
            return
        response = json.dumps(services(inputs())).encode("utf-8")
        writer.write(struct.pack("=I", len(response)) + response)
        writer.flush()


if __name__ == "__main__":
    if sys.platform not in ("darwin", "win32"):
        sys.exit("Requires macOS or Windows")
    serve(sys.stdin.buffer, sys.stdout.buffer,
          mac_inputs if sys.platform == "darwin" else windows_inputs)
