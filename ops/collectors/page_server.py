"""Add a readiness route to the companion page collector."""

from http.server import HTTPServer
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).with_name("code")))
from index import RequestHandler


class PageHandler(RequestHandler):
    def do_GET(self):
        if self.path == "/health":
            self._respond(200, {"success": True, "source": "page"})
            return
        super().do_GET()


if __name__ == "__main__":
    with HTTPServer(("0.0.0.0", 9000), PageHandler) as server:
        server.serve_forever()
