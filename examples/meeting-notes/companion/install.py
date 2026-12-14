"""Register only this extension ID in the current user's Chrome profile."""
import argparse
import json
from pathlib import Path
import re
import sys

NAME = "ai.kontour.station_meetings"


def install(extension_id):
    if not re.fullmatch("[a-p]{32}", extension_id):
        raise ValueError("Copy the 32-letter extension ID from chrome://extensions")
    home = Path.home()
    if sys.platform == "darwin":
        folder = home / "Library/Application Support/Google/Chrome/NativeMessagingHosts"
    elif sys.platform == "win32":
        folder = home / "AppData/Local/StationMeetingNotes"
    else:
        raise SystemExit("Requires macOS or Windows")
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    host = folder / "station-meetings.py"
    host.write_bytes(Path(__file__).with_name("native.py").read_bytes())
    host.chmod(0o700)
    manifest = folder / (NAME + ".json")
    if sys.platform == "win32":
        import winreg
        launcher = folder / "station-meetings.cmd"
        launcher.write_text(f'@echo off\n"{sys.executable}" "{host}"\n')
        host = launcher
    manifest.write_text(json.dumps({
        "name": NAME,
        "description": "Known meeting apps using the microphone",
        "path": str(host),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{extension_id}/"],
    }, indent=2))
    if sys.platform == "win32":
        key = rf"Software\Google\Chrome\NativeMessagingHosts\{NAME}"
        winreg.SetValue(winreg.HKEY_CURRENT_USER, key, winreg.REG_SZ, str(manifest))
    print(manifest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extension_id")
    install(parser.parse_args().extension_id)
