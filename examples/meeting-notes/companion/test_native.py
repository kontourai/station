import io
import json
import struct
import unittest

from native import serve, services


class PresenceTest(unittest.TestCase):
    def test_only_known_services(self):
        self.assertEqual(services(["us.zoom.xos", "zoom.exe", "com.microsoft.teams2",
                                   "SLACK.EXE", "chrome.exe", "private.other"]),
                         ["Slack", "Teams", "Zoom"])

    def test_chrome_protocol_and_departure(self):
        probes = iter([["Discord.exe", "private.exe"], []])
        request = struct.pack("=I", 10) + b'"presence"'
        output = io.BytesIO()
        serve(io.BytesIO(request * 2), output, lambda: next(probes))
        output.seek(0)
        for expected in [["Discord"], []]:
            size = struct.unpack("=I", output.read(4))[0]
            self.assertEqual(json.loads(output.read(size)), expected)
        self.assertEqual(output.read(), b"")

    def test_unknown_command_does_not_probe(self):
        output = io.BytesIO()
        serve(io.BytesIO(struct.pack("=I", 10) + b'"anything"'), output,
              lambda: self.fail("unexpected probe"))
        self.assertEqual(output.getvalue(), b"")


if __name__ == "__main__":
    unittest.main()
