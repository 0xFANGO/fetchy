import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import http from 'node:http';
import {syncBuiltinESMExports} from 'node:module';
import test from 'node:test';
import {
	DEFAULT_WEB_UA,
	knownHost,
	openWeb,
	parseScutilProxy,
	readBounded,
	resetSystemProxyCache,
	shouldBypassProxy,
} from '../src/public-http.mjs';

async function startHttpServer(t, handler) {
	const server = http.createServer(handler);
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(async () => {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	});
	return `http://127.0.0.1:${server.address().port}`;
}

test('knownHost recognizes rednotecdn.com, biliimg.com, akamaized.net, and newly added mobile/short hosts', () => {
	for (const host of [
		'rednotecdn.com',
		'sns-v8.rednotecdn.com',
		'archive.biliimg.com',
		'biliimg.com',
		'upos-hz-mirrorakam.akamaized.net',
		'akamaized.net',
		'bili2233.cn',
		'm.douyin.com',
		'm.xiaohongshu.com',
	]) {
		assert.equal(knownHost(host), true, `${host} must be recognized as a known host`);
	}
	for (const bad of ['evil-rednotecdn.com', 'biliimg.com.evil.test', '192-168-1-1.nip.io']) {
		assert.equal(knownHost(bad), false, `${bad} must not be recognized`);
	}
});

test('openWeb sends modern browser User-Agent and retries transient HTTP 5xx/429 and ECONNRESET up to 2 times', async (t) => {
	let attempts = 0;
	let seenUa = '';
	const origin = await startHttpServer(t, (req, res) => {
		attempts++;
		seenUa = req.headers['user-agent'] ?? '';
		if (req.url === '/transient-http') {
			if (attempts === 1) return res.writeHead(502).end('bad gateway');
			if (attempts === 2) return res.writeHead(429).end('rate limited');
			return res.writeHead(200, {'content-type': 'text/plain'}).end('recovered');
		}
		if (req.url === '/transient-reset') {
			if (attempts < 3) {
				req.socket.destroy();
				return;
			}
			return res.writeHead(200, {'content-type': 'text/plain'}).end('reset-ok');
		}
		if (req.url === '/not-found') {
			return res.writeHead(404).end('gone');
		}
		res.writeHead(503).end('always down');
	});

	const first = await openWeb(`${origin}/transient-http`, {
		localOrigin: origin,
		retryDelayMs: 5,
	});
	assert.equal((await readBounded(first.response, 1024)).toString('utf8'), 'recovered');
	assert.equal(attempts, 3);
	assert.equal(seenUa, DEFAULT_WEB_UA);
	assert.doesNotMatch(seenUa, /Fetchy\/1\.0/);

	attempts = 0;
	const second = await openWeb(`${origin}/transient-reset`, {
		localOrigin: origin,
		retryDelayMs: 5,
	});
	assert.equal((await readBounded(second.response, 1024)).toString('utf8'), 'reset-ok');
	assert.equal(attempts, 3);

	attempts = 0;
	await assert.rejects(openWeb(`${origin}/not-found`, {localOrigin: origin, retryDelayMs: 5}), {
		code: 'network_error',
		httpStatus: 404,
	});
	assert.equal(attempts, 1, 'non-transient 404 must not consume retry attempts');

	attempts = 0;
	await assert.rejects(openWeb(`${origin}/always-503`, {localOrigin: origin, retryDelayMs: 5}), {
		code: 'network_error',
		httpStatus: 503,
	});
	assert.equal(attempts, 3, 'bounded retry stops after 1 initial + 2 retries');

	attempts = 0;
	const controller = new AbortController();
	const pending = openWeb(`${origin}/always-503`, {
		localOrigin: origin,
		retryDelayMs: 500,
		signal: controller.signal,
	});
	setTimeout(() => controller.abort(), 15);
	await assert.rejects(pending, {code: 'cancelled'});
});

test('scutil --proxy parser, ExceptionsList / NO_PROXY bypass, and SSRF enforcement with proxy', async (t) => {
	resetSystemProxyCache();
	const sampleScutil = `<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : 192.168.0.0/16
    2 : 10.0.0.0/8
    3 : localhost
    4 : *.local
    5 : <local>
    6 : *.internal.example
  }
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
}`;
	const parsed = parseScutilProxy(sampleScutil);
	assert.equal(parsed.httpProxy, 'http://127.0.0.1:7897');
	assert.equal(parsed.httpsProxy, 'http://127.0.0.1:7897');
	assert.ok(parsed.exceptions.includes('192.168.0.0/16'));

	assert.equal(shouldBypassProxy(new URL('https://localhost/a'), parsed.exceptions, ''), true);
	assert.equal(shouldBypassProxy(new URL('https://intranet/a'), parsed.exceptions, ''), true);
	assert.equal(
		shouldBypassProxy(new URL('https://api.internal.example/a'), parsed.exceptions, ''),
		true,
	);
	assert.equal(shouldBypassProxy(new URL('http://192.168.1.50/a'), parsed.exceptions, ''), true);
	assert.equal(
		shouldBypassProxy(new URL('https://www.bilibili.com/video/BV1'), parsed.exceptions, ''),
		false,
	);
	assert.equal(
		shouldBypassProxy(
			new URL('https://www.bilibili.com/video/BV1'),
			parsed.exceptions,
			'bilibili.com,example.org',
		),
		true,
	);

	let proxyHits = 0;
	const proxyOrigin = await startHttpServer(t, (req, res) => {
		proxyHits++;
		res.writeHead(200, {'content-type': 'text/plain'}).end(`proxied:${req.url}`);
	});

	// SSRF targets must still be rejected even when an explicit proxy is configured.
	for (const blocked of [
		'https://198.18.0.5/a',
		'http://127.0.0.1:8080/admin',
		'https://192.168.1.1/router',
		'http://localhost/secret',
	]) {
		await assert.rejects(openWeb(blocked, {proxy: proxyOrigin}), {code: 'invalid_url'});
	}
	assert.equal(proxyHits, 0);

	// Known public host over plain HTTP routes cleanly through the configured proxy.
	const dnsMock = t.mock.method(dns, 'lookup', async () => [{address: '93.184.216.34', family: 4}]);
	syncBuiltinESMExports();
	t.after(() => {
		dnsMock.mock.restore();
		syncBuiltinESMExports();
	});
	const proxied = await openWeb('http://www.bilibili.com/index.html', {proxy: proxyOrigin});
	const body = (await readBounded(proxied.response, 1024)).toString('utf8');
	assert.equal(body, 'proxied:http://www.bilibili.com/index.html');
	assert.equal(proxyHits, 1);
});

test('openWeb pins vetted IP for proxied non-knownHost targets and aborts stalled streams on idleTimeoutMs', async (t) => {
	const seen = [];
	const proxyServer = http.createServer((req, res) => {
		seen.push({method: req.method, url: req.url, host: req.headers.host});
		res.writeHead(200, {'content-type': 'text/plain'}).end('ok');
	});
	const connectSeen = [];
	proxyServer.on('connect', (req, clientSocket) => {
		connectSeen.push({url: req.url, host: req.headers.host});
		clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
		clientSocket.destroy();
	});
	await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
	t.after(async () => {
		proxyServer.closeAllConnections();
		await new Promise((resolve) => proxyServer.close(resolve));
	});
	const proxyUrl = `http://127.0.0.1:${proxyServer.address().port}`;

	const dnsMock = t.mock.method(dns, 'lookup', async () => [{address: '93.184.216.34', family: 4}]);
	syncBuiltinESMExports();
	t.after(() => {
		dnsMock.mock.restore();
		syncBuiltinESMExports();
	});

	const unlisted = await openWeb('http://example.com/path?q=1', {proxy: proxyUrl});
	assert.equal((await readBounded(unlisted.response, 64)).toString('utf8'), 'ok');
	assert.deepEqual(seen[0], {
		method: 'GET',
		url: 'http://93.184.216.34/path?q=1',
		host: 'example.com',
	});

	await assert.rejects(openWeb('https://example.com/secure', {proxy: proxyUrl, retries: 0}), {
		code: 'network_error',
	});
	assert.deepEqual(connectSeen[0], {
		url: '93.184.216.34:443',
		host: '93.184.216.34:443',
	});

	// Stalled stream mid-body triggers socket idle timeout instead of hanging indefinitely.
	const stallServer = await startHttpServer(t, (_req, res) => {
		res.writeHead(200, {'content-type': 'video/mp4', 'content-length': '10000'});
		res.write('partial');
		// intentionally keep socket open without finishing
	});
	const stalled = await openWeb(`${stallServer}/stall.mp4`, {
		localOrigin: stallServer,
		idleTimeoutMs: 60,
		retries: 0,
	});
	await assert.rejects(readBounded(stalled.response, 1024), {code: 'ETIMEDOUT'});
});
