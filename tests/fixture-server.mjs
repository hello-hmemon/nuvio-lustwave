import http from "node:http";
import fs from "node:fs";

const DECIMAL_RE = /^(?:0|[1-9][0-9]*)$/;

function parseRange(spec, size) {
  // returns { status: "full" } | { status: "partial", start, end } | { status: "unsatisfiable" } | { status: "malformed" }
  const trimmed = spec.trim();
  if (trimmed === "") return { status: "malformed" };
  const parts = trimmed.split(",");
  if (parts.length > 1) {
    // valid multiple ranges -> ignore and return full 200
    return { status: "full" };
  }
  const field = parts[0].trim();
  if (!field.startsWith("bytes=")) return { status: "malformed" };
  const rangeSpec = field.slice("bytes=".length).trim();
  if (rangeSpec === "") return { status: "malformed" };
  const segments = rangeSpec.split("-");
  if (segments.length !== 2) return { status: "malformed" };
  const [a, b] = segments;
  const aTrim = a.trim();
  const bTrim = b.trim();
  if (aTrim === "" && bTrim === "") return { status: "malformed" };

  if (aTrim === "") {
    // suffix: bytes=-N
    if (!DECIMAL_RE.test(bTrim)) return { status: "malformed" };
    const suffix = Number(bTrim);
    if (suffix <= 0) return { status: "malformed" };
    if (size === 0) return { status: "unsatisfiable" };
    const len = Math.min(suffix, size);
    const start = size - len;
    const end = size - 1;
    return { status: "partial", start, end };
  }

  if (!DECIMAL_RE.test(aTrim)) return { status: "malformed" };
  const start = Number(aTrim);
  if (bTrim === "") {
    // bytes=N-
    if (start >= size) {
      if (size === 0) return { status: "unsatisfiable" };
      return { status: "unsatisfiable" };
    }
    const end = size - 1;
    return { status: "partial", start, end };
  }
  if (!DECIMAL_RE.test(bTrim)) return { status: "malformed" };
  const endRaw = Number(bTrim);
  if (start >= size) {
    return { status: "unsatisfiable" };
  }
  const end = Math.min(endRaw, size - 1);
  if (end < start) {
    return { status: "unsatisfiable" };
  }
  return { status: "partial", start, end };
}

export async function createFixtureServer(fixturePath) {
  const stat = fs.statSync(fixturePath);
  const size = stat.size;
  const buf = fs.readFileSync(fixturePath);

  let closed = false;
  let closePromise = null;
  const server = http.createServer((req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.statusCode = 405;
      res.end();
      return;
    }
    const isHead = method === "HEAD";

    if (isHead) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Content-Length", String(size));
      res.setHeader("Accept-Ranges", "bytes");
      res.end();
      return;
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader === undefined) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Content-Length", String(size));
      res.setHeader("Accept-Ranges", "bytes");
      res.end(buf);
      return;
    }

    const parsed = parseRange(rangeHeader, size);
    if (parsed.status === "malformed" || parsed.status === "full") {
      // ignore malformed/unsupported/multiple -> full 200
      res.statusCode = 200;
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Content-Length", String(size));
      res.setHeader("Accept-Ranges", "bytes");
      res.end(buf);
      return;
    }
    if (parsed.status === "unsatisfiable") {
      res.statusCode = 416;
      res.setHeader("Content-Range", `bytes */${size}`);
      res.end();
      return;
    }

    const { start, end } = parsed;
    const chunk = buf.subarray(start, end + 1);
    res.statusCode = 206;
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Length", String(chunk.length));
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    res.end(chunk);
  });

  server.on("connection", (socket) => {
    socket.on("close", () => {});
  });

  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        server,
        url: `http://127.0.0.1:${port}`,
        close: () => {
          if (closePromise) return closePromise;
          closePromise = new Promise((res) => {
            if (closed) {
              res();
              return;
            }
            closed = true;
            server.closeAllConnections?.();
            server.close(() => res());          });
          return closePromise;
        },
      });
    };
    server.once("error", onError);
    server.listen(0, "127.0.0.1", onListening);
  });
}
