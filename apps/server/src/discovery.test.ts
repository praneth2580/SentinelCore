import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { after, before, test } from "node:test";
import { onvifStreams, probeOnvif, securityHeader, tag } from "./discovery/onvif.js";
import { authorization, parseChallenge, parseResponse, rtspRequest } from "./discovery/rtsp.js";
import {
  candidatePaths, clientAddress, isPrivateIPv4, pickAnalysisStream, resolveStream, subnetsToScan, subStreamPath, suggestedName,
  withCredentials, type FoundCamera,
} from "./discovery/scan.js";

const md5 = (s: string) => createHash("md5").update(s).digest("hex");

// ---- RTSP ----

test("digest login matches RFC 2617's worked example", () => {
  const challenge = 'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"';
  // RFC 2617 uses GET; the formula is the same for RTSP methods.
  const header = authorization(challenge, "GET", "/dir/index.html", { username: "Mufasa", password: "Circle Of Life" }, "0a4f113b");
  assert.match(header, /response="6629fae49393a05397450978507c4ef1"/);
  assert.match(header, /qop=auth, nc=00000001, cnonce="0a4f113b"/);
  assert.match(header, /opaque="5ccc069c403ebaf9f0171e9517f40e41"/);
});

test("basic login and challenge parsing", () => {
  assert.equal(authorization('Basic realm="cam"', "DESCRIBE", "/", { username: "admin", password: "a:b" }), `Basic ${Buffer.from("admin:a:b").toString("base64")}`);
  assert.deepEqual(parseChallenge('Digest realm="IP Camera(C2358)", nonce=abc123'), { scheme: "digest", params: { realm: "IP Camera(C2358)", nonce: "abc123" } });
});

test("RTSP responses are parsed, preferring a Digest challenge", () => {
  const r = parseResponse('RTSP/1.0 401 Unauthorized\r\nCSeq: 1\r\nWWW-Authenticate: Digest realm="x", nonce="n"\r\nWWW-Authenticate: Basic realm="x"\r\n\r\n');
  assert.equal(r?.status, 401);
  assert.match(r!.headers["www-authenticate"], /^Digest/);
  assert.equal(parseResponse("RTSP/1.0 200 OK\r\nCSeq: 1\r\n"), null); // incomplete
  assert.throws(() => parseResponse("HTTP/1.1 200 OK\r\n\r\n"));
});

// A fake camera: DESCRIBE on `path` with Digest login admin / "p@ss:word".
function fakeCamera(paths: string | string[], server = "Hikvision-Webs"): Server {
  const realm = "IP Camera";
  const nonce = "0123456789abcdef";
  return createServer((socket) => {
    socket.on("data", (data) => {
      const text = data.toString();
      const [method, uri] = text.split(" ");
      const cseq = /CSeq: (\d+)/.exec(text)?.[1] ?? "1";
      const head = (status: string, extra = "") => socket.end(`RTSP/1.0 ${status}\r\nCSeq: ${cseq}\r\nServer: ${server}\r\n${extra}\r\n`);
      if (method === "OPTIONS") return head("200 OK", "Public: OPTIONS, DESCRIBE\r\n");
      const auth = /Authorization: Digest (.*)\r\n/.exec(text)?.[1];
      if (!auth) return head("401 Unauthorized", `WWW-Authenticate: Digest realm="${realm}", nonce="${nonce}"\r\n`);
      const p = parseChallenge(`Digest ${auth}`).params;
      const expected = md5(`${md5(`admin:${realm}:p@ss:word`)}:${nonce}:${md5(`DESCRIBE:${p.uri}`)}`);
      if (p.username !== "admin" || p.response !== expected) return head("401 Unauthorized", `WWW-Authenticate: Digest realm="${realm}", nonce="${nonce}"\r\n`);
      if (![paths].flat().includes(new URL(uri).pathname + new URL(uri).search)) return head("404 Not Found");
      head("200 OK", "Content-Type: application/sdp\r\nContent-Length: 0\r\n");
    });
  });
}

let camera: Server;
let cameraPort = 0;
before(async () => {
  camera = fakeCamera("/Streaming/Channels/101");
  await new Promise<void>((r) => camera.listen(0, "127.0.0.1", r));
  cameraPort = (camera.address() as AddressInfo).port;
});
after(() => camera.close());

const found = (): FoundCamera => ({ host: "127.0.0.1", name: "Hikvision camera", kind: "rtsp", onvif_port: null, rtsp_ports: [cameraPort], http_port: null, server: "Hikvision-Webs" });

test("talks to a camera that wants a Digest login", async () => {
  assert.equal((await rtspRequest("127.0.0.1", cameraPort, "OPTIONS", "/")).headers.server, "Hikvision-Webs");
  assert.equal((await rtspRequest("127.0.0.1", cameraPort, "DESCRIBE", "/Streaming/Channels/101")).status, 401);
  assert.equal((await rtspRequest("127.0.0.1", cameraPort, "DESCRIBE", "/Streaming/Channels/101", { username: "admin", password: "p@ss:word" })).status, 200);
});

test("finds the video address with the right login", async () => {
  const result = await resolveStream(found(), { username: "admin", password: "p@ss:word" });
  assert.deepEqual(result, { ok: true, source_url: `rtsp://admin:p%40ss%3Aword@127.0.0.1:${cameraPort}/Streaming/Channels/101`,
                             detail: "/Streaming/Channels/101", analysis_url: null });
  // The address survives being parsed back, password included.
  assert.equal(decodeURIComponent(new URL((result as { source_url: string }).source_url).password), "p@ss:word");
});

test("says when a login is needed or wrong", async () => {
  assert.equal((await resolveStream(found())).ok === false && (await resolveStream(found()) as { reason: string }).reason, "login_needed");
  const wrong = await resolveStream(found(), { username: "admin", password: "nope" });
  assert.equal(!wrong.ok && wrong.reason, "login_wrong");
});

test("finds a path that isn't the maker's usual one", async () => {
  const odd = fakeCamera("/live/ch00_0", "Rtsp Server/3.0");
  await new Promise<void>((r) => odd.listen(0, "127.0.0.1", r));
  const port = (odd.address() as AddressInfo).port;
  const result = await resolveStream({ ...found(), name: "Camera", server: "Rtsp Server/3.0", rtsp_ports: [port] }, { username: "admin", password: "p@ss:word" });
  odd.close();
  assert.equal(result.ok && result.detail, "/live/ch00_0");
});

test("finds the camera's smaller stream for looking for people", async () => {
  const both = fakeCamera(["/Streaming/Channels/101", "/Streaming/Channels/102"]);
  await new Promise<void>((r) => both.listen(0, "127.0.0.1", r));
  const port = (both.address() as AddressInfo).port;
  const result = await resolveStream({ ...found(), rtsp_ports: [port] }, { username: "admin", password: "p@ss:word" });
  both.close();
  assert.equal(result.ok && result.analysis_url, `rtsp://admin:p%40ss%3Aword@127.0.0.1:${port}/Streaming/Channels/102`);
  assert.equal(subStreamPath("/cam/realmonitor?channel=1&subtype=0"), "/cam/realmonitor?channel=1&subtype=1");
  assert.equal(subStreamPath("/live"), null);
});

test("picks the smallest usable ONVIF stream, clearly smaller than the main one", () => {
  const main = { width: 2560, height: 1440 };
  const streams = [main, { width: 1920, height: 1080 }, { width: 640, height: 360 }, { width: 176, height: 144 }];
  assert.equal(pickAnalysisStream(streams, main)?.width, 640);
  assert.equal(pickAnalysisStream([main, { width: 2304, height: 1296 }], main), null);
  assert.equal(pickAnalysisStream([main], main), null);
});

test("stream addresses are tried in the maker's order", () => {
  assert.equal(candidatePaths({ kind: "rtsp", server: "Dahua Rtsp Server", name: "Camera" })[0], "/cam/realmonitor?channel=1&subtype=0");
  assert.equal(candidatePaths({ kind: "rtsp", server: null, name: "TP-Link Tapo C200" })[0], "/stream1");
  assert.equal(candidatePaths({ kind: "ipwebcam", server: null, name: "phone" })[0], "/h264_ulaw.sdp");
  assert.equal(withCredentials("rtsp://10.0.0.5:554/x", undefined), "rtsp://10.0.0.5:554/x");
});

test("found cameras get a name people recognise", () => {
  assert.equal(suggestedName({ manufacturer: "Pavel Khlebovich", model: "IP Webcam" }), "Phone camera (IP Webcam)");
  assert.equal(suggestedName({ title: "IP Webcam" }), "Phone camera (IP Webcam)");
  assert.equal(suggestedName({ manufacturer: "CP PLUS", model: "CP-UNC-TA21PL3" }), "CP PLUS CP-UNC-TA21PL3");
  assert.equal(suggestedName({ server: "Hikvision-Webs" }), "Hikvision camera");
  assert.equal(suggestedName({ server: "Rtsp Server/3.0" }), "Camera");
});

// ---- ONVIF ----

test("tags are read whatever their namespace prefix", () => {
  assert.equal(tag("<tt:Uri>rtsp://a/b?x=1&amp;y=2</tt:Uri>", "Uri"), "rtsp://a/b?x=1&y=2");
  assert.equal(tag('<Manufacturer xmlns="x">HIKVISION</Manufacturer>', "Manufacturer"), "HIKVISION");
  assert.equal(tag("<a>1</a>", "b"), null);
});

test("the WS-Security password digest follows the ONVIF formula", () => {
  const nonce = Buffer.from("0123456789abcdef");
  const now = Date.UTC(2026, 11, 23, 10, 0, 0);
  const header = securityHeader({ username: "admin", password: "secret" }, 0, nonce, now);
  const expected = createHash("sha1").update(Buffer.concat([nonce, Buffer.from("2026-12-23T10:00:00Z"), Buffer.from("secret")])).digest("base64");
  assert.ok(header.includes(`>${expected}</Password>`));
  assert.ok(header.includes("<Created xmlns=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd\">2026-12-23T10:00:00Z</Created>"));
  // A camera whose clock is 1 hour ahead gets a matching time.
  assert.ok(securityHeader({ username: "a", password: "b" }, 3600_000, nonce, now).includes("2026-12-23T11:00:00Z"));
});

test("asks an ONVIF camera for its streams", async () => {
  const server = createHttpServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const reply = (inner: string) => res.end(`<?xml version="1.0"?><s:Envelope xmlns:s="x"><s:Body>${inner}</s:Body></s:Envelope>`);
      const authed = body.includes("<Username>admin</Username>");
      if (body.includes("GetSystemDateAndTime")) return reply("<tds:GetSystemDateAndTimeResponse><tt:UTCDateTime><tt:Time><tt:Hour>10</tt:Hour><tt:Minute>0</tt:Minute><tt:Second>0</tt:Second></tt:Time><tt:Date><tt:Year>2026</tt:Year><tt:Month>12</tt:Month><tt:Day>23</tt:Day></tt:Date></tt:UTCDateTime></tds:GetSystemDateAndTimeResponse>");
      if (body.includes("GetDeviceInformation")) return reply("<tds:GetDeviceInformationResponse><tds:Manufacturer>CP PLUS</tds:Manufacturer><tds:Model>CP-UNC-TA21PL3</tds:Model></tds:GetDeviceInformationResponse>");
      if (!authed) { res.statusCode = 400; return reply("<s:Fault><s:Reason>Sender not Authorized</s:Reason></s:Fault>"); }
      if (body.includes("GetCapabilities")) return reply("<tds:GetCapabilitiesResponse><tt:Media><tt:XAddr>http://10.9.9.9/onvif/media_service</tt:XAddr></tt:Media></tds:GetCapabilitiesResponse>");
      if (body.includes("GetProfiles")) return reply(
        '<trt:Profiles token="sub"><tt:Name>Sub</tt:Name><tt:VideoEncoderConfiguration><tt:Resolution><tt:Width>640</tt:Width><tt:Height>360</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration></trt:Profiles>'
        + '<trt:Profiles token="main"><tt:Name>Main</tt:Name><tt:VideoEncoderConfiguration><tt:Resolution><tt:Width>1920</tt:Width><tt:Height>1080</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration></trt:Profiles>');
      if (body.includes("GetStreamUri")) {
        const token = /<ProfileToken>(\w+)<\/ProfileToken>/.exec(body)?.[1];
        return reply(`<trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>rtsp://10.9.9.9:554/cam/realmonitor?channel=1&amp;subtype=${token === "main" ? 0 : 1}</tt:Uri></trt:MediaUri></trt:GetStreamUriResponse>`);
      }
      res.statusCode = 500;
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    const device = await probeOnvif("127.0.0.1", port);
    assert.equal(device?.manufacturer, "CP PLUS");
    assert.equal(device?.model, "CP-UNC-TA21PL3");
    const streams = await onvifStreams("127.0.0.1", port, { username: "admin", password: "x" });
    assert.deepEqual(streams.map((s) => [s.width, s.uri]), [
      [1920, "rtsp://10.9.9.9:554/cam/realmonitor?channel=1&subtype=0"],
      [640, "rtsp://10.9.9.9:554/cam/realmonitor?channel=1&subtype=1"],
    ]);
    await assert.rejects(onvifStreams("127.0.0.1", port, { username: "guest", password: "x" }), /login refused/);
    assert.equal(await probeOnvif("127.0.0.1", cameraPort), null); // an RTSP-only port isn't ONVIF
  } finally {
    server.close();
  }
});

// ---- where to search ----

test("searches home networks only, most likely first", () => {
  assert.equal(isPrivateIPv4("192.168.1.20"), true);
  assert.equal(isPrivateIPv4("172.20.0.4"), true);
  assert.equal(isPrivateIPv4("100.101.102.103"), false); // Tailscale
  assert.equal(isPrivateIPv4("8.8.8.8"), false);
  assert.equal(isPrivateIPv4("192.168.1"), false);
  const docker = new Set(["172.20.0"]);
  assert.deepEqual(subnetsToScan({ hostAddresses: ["192.168.1.20", "100.90.1.2"], clientIp: "172.20.0.1", cameraHosts: ["192.168.1.9", "10.0.5.20"] }, docker),
    ["192.168.1", "10.0.5"]);
  assert.deepEqual(subnetsToScan({ hostAddresses: [], clientIp: "192.168.0.14", cameraHosts: [], extra: ["192.168.50.9"] }, docker),
    ["192.168.50", "192.168.0"]);
  assert.equal(subnetsToScan({ hostAddresses: ["10.0.1.1", "10.0.2.1", "10.0.3.1", "10.0.4.1", "10.0.5.1"], clientIp: null, cameraHosts: [] }, docker).length, 4);
});

test("the browser's address comes from the web server's forwarding header", () => {
  assert.equal(clientAddress("192.168.1.14, 172.20.0.5", "172.20.0.5"), "192.168.1.14");
  assert.equal(clientAddress(undefined, "::ffff:172.20.0.5"), "172.20.0.5");
  assert.equal(clientAddress("fe80::1", undefined), null);
});
