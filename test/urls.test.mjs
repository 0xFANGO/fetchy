import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeUrl, resolveTarget} from '../src/urls.mjs';
import {browserPostTarget} from '../src/sites/page-posts.mjs';

test('sample identities and timestamps survive normalization without tracking', () => {
	assert.deepEqual(normalizeUrl('https://www.youtube.com/watch?v=EWvNQjAaOHw&t=4538s'), {
		platform: 'youtube',
		id: 'EWvNQjAaOHw',
		url: 'https://www.youtube.com/watch?v=EWvNQjAaOHw',
		startTimeSeconds: 4538,
	});
	assert.equal(
		normalizeUrl('https://www.douyin.com/jingxuan?modal_id=7695202760953793827').url,
		'https://www.douyin.com/video/7695202760953793827',
	);
	assert.equal(
		normalizeUrl('https://www.bilibili.com/video/BV19Pnb6REhD/?p=2&spm_id=tracker').url,
		'https://www.bilibili.com/video/BV19Pnb6REhD/?p=2',
	);
	const note = normalizeUrl(
		'https://www.xiaohongshu.com/explore/6adb92b90000000031037a66?xsec_token=a%2Bb%3D&xsec_source=pc_feed&tracking=1',
	);
	assert.equal(new URL(note.url).searchParams.get('xsec_token'), 'a+b=');
	assert.equal(new URL(note.url).searchParams.has('tracking'), false);
});
test('rednote shares and collection cards retain their serving host and note identity', async () => {
	const id = '6adb92b90000000031037a66';
	for (const host of ['rednote.com', 'www.rednote.com']) {
		for (const prefix of ['explore', 'discovery/item', 'board/saved', 'user/profile/ab12']) {
			const target = normalizeUrl(`https://${host}/${prefix}/${id}?xsec_token=a%2Bb&tracking=1`);
			assert.equal(target.platform, 'xiaohongshu');
			assert.equal(target.id, id);
			assert.equal(target.url, `https://${host}/explore/${id}?xsec_token=a%2Bb`);
		}
	}
	const resolved = await resolveTarget('https://xhslink.com/example', {
		fetchImpl: async () =>
			new Response(null, {
				status: 302,
				headers: {location: `https://www.rednote.com/explore/${id}`},
			}),
	});
	assert.equal(resolved.url, `https://www.rednote.com/explore/${id}`);
	for (const host of ['evilrednote.com', 'rednote.com.evil.test', 'other.rednote.com'])
		assert.throws(() => normalizeUrl(`https://${host}/explore/${id}`), {
			code: 'unsupported_platform',
		});
});
test('share prose, short YouTube URL, and long timestamp', () => {
	assert.equal(
		normalizeUrl('来看看 https://youtu.be/EWvNQjAaOHw?t=1h15m38s 复制打开').startTimeSeconds,
		4538,
	);
});

test('X and Twitter post links preserve the exact post ID and discard tracking', () => {
	const id = '1600252502217211904';
	const canonical = `https://x.com/i/web/status/${id}`;
	for (const input of [
		`https://x.com/USGSVolcanoes/status/${id}`,
		`https://twitter.com/USGSVolcanoes/status/${id}/?s=20&t=tracking`,
		`https://www.twitter.com/i/web/status/${id}#fragment`,
		`https://www.x.com/example_1/status/${id}`,
		canonical,
	]) {
		assert.deepEqual(normalizeUrl(input), {
			platform: 'x',
			id,
			url: canonical,
			startTimeSeconds: null,
		});
	}
});

test('X requires a single post URL on an exact site host', () => {
	for (const pathname of [
		'/USGSVolcanoes',
		'/i/bookmarks',
		'/i/lists/123',
		'/USGSVolcanoes/status/abc',
		'/USGSVolcanoes/status/123/video/1',
		'/USGSVolcanoes/status/123/photo/2',
	]) {
		assert.throws(() => normalizeUrl(`https://x.com${pathname}`), {code: 'invalid_url'});
	}
	for (const host of ['x.com.example.org', 'not-twitter.com']) {
		assert.throws(() => normalizeUrl(`https://${host}/example/status/123`), {
			code: 'unsupported_platform',
		});
	}
	for (const articlePath of [
		'/USGSVolcanoes/article/1600252502217211904',
		'/i/article/1600252502217211904',
		'/i/articles/1600252502217211904',
	]) {
		assert.throws(() => normalizeUrl(`https://x.com${articlePath}`), {code: 'invalid_url'});
		assert.deepEqual(browserPostTarget(new URL(`https://x.com${articlePath}?s=20`)), {
			platform: 'x',
			id: '1600252502217211904',
			url: `https://x.com${articlePath}`,
			pageOnly: true,
		});
	}
});

test('reject unrelated hosts, ambiguous content, credentials and invalid page', () => {
	for (const url of [
		'https://youtube.com.evil.test/watch?v=EWvNQjAaOHw',
		'http://youtu.be/EWvNQjAaOHw',
		'https://u:p@youtu.be/EWvNQjAaOHw',
		'https://www.youtube.com/playlist?list=abc',
		'https://www.bilibili.com/video/BV19Pnb6REhD/?p=-1',
		'https://youtu.be/EWvNQjAaOHw https://youtu.be/aaaaaaaaaaa',
	])
		assert.throws(() => normalizeUrl(url));
});
test('short redirect validates every destination before requesting it', async () => {
	let calls = 0;
	const badFetch = async () => {
		calls++;
		return new Response(null, {status: 302, headers: {location: 'https://127.0.0.1/internal'}});
	};
	await assert.rejects(resolveTarget('https://b23.tv/example', {fetchImpl: badFetch}), {
		code: 'unsupported_platform',
	});
	assert.equal(calls, 1);
	const goodFetch = async () =>
		new Response(null, {
			status: 302,
			headers: {location: 'https://www.bilibili.com/video/BV19Pnb6REhD/?p=3'},
		});
	assert.equal((await resolveTarget('https://b23.tv/example', {fetchImpl: goodFetch})).page, 3);
});
test('Douyin share video hosts normalize the exact string identity and discard tracking', () => {
	const id = '7677789451007649658';
	for (const host of ['www.iesdouyin.com', 'iesdouyin.com']) {
		assert.deepEqual(normalizeUrl(`https://${host}/share/video/${id}/?region=CN&mid=tracking`), {
			platform: 'douyin',
			id,
			url: `https://www.douyin.com/video/${id}`,
			startTimeSeconds: null,
		});
	}
});
test('real-shaped Douyin short-link 302 resolves directly to the canonical video target', async () => {
	const calls = [];
	const fetchImpl = async (url, options) => {
		calls.push({url, redirect: options.redirect});
		return new Response(null, {
			status: 302,
			headers: {
				location:
					'https://www.iesdouyin.com/share/video/7677789451007649658/?region=CN&mid=tracking',
			},
		});
	};
	const result = await resolveTarget('https://v.douyin.com/vcqxnm6nUmw/', {fetchImpl});
	assert.deepEqual(result, {
		platform: 'douyin',
		id: '7677789451007649658',
		url: 'https://www.douyin.com/video/7677789451007649658',
		startTimeSeconds: null,
	});
	assert.deepEqual(calls, [{url: 'https://v.douyin.com/vcqxnm6nUmw/', redirect: 'manual'}]);
});
test('Douyin share support does not admit lookalike hosts or other share paths', async () => {
	const id = '7677789451007649658';
	const invalidHosts = ['www.iesdouyin.com.evil.test', 'fake-iesdouyin.com', 'share.iesdouyin.com'];
	for (const host of invalidHosts) {
		assert.throws(() => normalizeUrl(`https://${host}/share/video/${id}/`), {
			code: 'unsupported_platform',
		});
	}
	for (const path of [
		`/share/user/${id}/`,
		`/share/note/${id}/`,
		`/video/${id}/`,
		`/share/video/${id}/extra`,
		'/share/video/not-a-number/',
		`/share/user/${id}/?modal_id=${id}`,
	]) {
		assert.throws(() => normalizeUrl(`https://www.iesdouyin.com${path}`), {code: 'invalid_url'});
	}
	let calls = 0;
	await assert.rejects(
		resolveTarget('https://v.douyin.com/vcqxnm6nUmw/', {
			fetchImpl: async () => {
				calls++;
				return new Response(null, {
					status: 302,
					headers: {
						location: `https://www.iesdouyin.com.evil.test/share/video/${id}/`,
					},
				});
			},
		}),
		{code: 'unsupported_platform'},
	);
	assert.equal(calls, 1);
});

test('bili2233.cn, m.douyin.com, and m.xiaohongshu.com normalize to canonical targets', async () => {
	const biliResolved = await resolveTarget('看这个 https://bili2233.cn/AbCdEf复制打开', {
		fetchImpl: async (url) => {
			assert.equal(url, 'https://bili2233.cn/AbCdEf');
			return new Response(null, {
				status: 302,
				headers: {location: 'https://m.bilibili.com/video/BV19Pnb6REhD/?p=2&share_source=copy'},
			});
		},
	});
	assert.deepEqual(biliResolved, {
		platform: 'bilibili',
		id: 'BV19Pnb6REhD',
		page: 2,
		url: 'https://www.bilibili.com/video/BV19Pnb6REhD/?p=2',
		startTimeSeconds: null,
	});

	const dyId = '7677789451007649658';
	for (const dyUrl of [
		`https://m.douyin.com/share/video/${dyId}/?region=CN`,
		`https://m.douyin.com/video/${dyId}`,
		`https://m.douyin.com/ root?modal_id=${dyId}`.replace(' root', ''),
	]) {
		assert.equal(normalizeUrl(dyUrl).url, `https://www.douyin.com/video/${dyId}`);
	}

	const xhsId = '6adb92b90000000031037a66';
	const xhs = normalizeUrl(
		`https://m.xiaohongshu.com/discovery/item/${xhsId}?xsec_token=tok123&xsec_source=pc_feed&utm=1`,
	);
	assert.equal(xhs.platform, 'xiaohongshu');
	assert.equal(xhs.id, xhsId);
	assert.equal(
		xhs.url,
		`https://www.xiaohongshu.com/explore/${xhsId}?xsec_token=tok123&xsec_source=pc_feed`,
	);
});
