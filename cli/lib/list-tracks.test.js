import {afterEach, describe, expect, test} from 'bun:test'
import {sdk} from '@radio4000/sdk'
import trackList from '../commands/track/list.js'
import {listTracks} from './data.js'

// Answers the database requests listTracks makes, and records them, so the
// tests can check what is asked of the server without touching it.
const realFetch = sdk.supabase.rest.fetch
afterEach(() => {
	sdk.supabase.rest.fetch = realFetch
})

function fakeDatabase(pages = []) {
	const requests = []
	sdk.supabase.rest.fetch = async (input) => {
		const url = new URL(input)
		requests.push(url)
		const table = url.pathname.split('/').pop()
		const body =
			table === 'channels_with_tracks'
				? {
						id: `id-${url.searchParams.get('slug').slice(3)}`,
						slug: url.searchParams.get('slug').slice(3),
						name: 'x'
					}
				: (pages.shift() ?? [])
		return new Response(JSON.stringify(body), {
			status: 200,
			headers: {'content-type': 'application/json'}
		})
	}
	return requests
}

const reads = (requests, table) =>
	requests.filter((u) => u.pathname.endsWith(`/${table}`))

const link = (added_at, track) => ({
	added_at,
	channel: {slug: track.slug ?? 'oskar'},
	track: {
		id: track.id,
		title: track.title ?? 'A song',
		url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
		created_at: track.created_at,
		updated_at: track.created_at
	}
})

describe('r4 track list without --channel', () => {
	test('sends one request, limited to 10 by the server, in an indexed order', async () => {
		const requests = fakeDatabase([[]])
		await trackList.run(['--format', 'json'])
		expect(requests).toHaveLength(1)
		const url = requests[0]
		expect(url.pathname).toEndWith('/channel_tracks')
		expect(url.searchParams.get('limit')).toBe('10')
		expect(url.searchParams.get('offset')).toBeNull()
		expect(url.searchParams.get('order')).toBe('created_at.desc,id.desc')
		// Not the search index: it's large and the schema drops it
		expect(url.searchParams.get('select')).not.toContain('fts')
	})

	test('--sort added sends one request for the newest visible links', async () => {
		const requests = fakeDatabase([[]])
		await trackList.run(['--sort', 'added', '--limit', '1', '--format', 'json'])
		expect(requests).toHaveLength(1)
		const url = requests[0]
		expect(url.pathname).toEndWith('/channel_track')
		// Inner joins: links to channels the reader can't see (quarantined) are
		// dropped before the limit, so they never take a slot.
		const select = url.searchParams.get('select')
		expect(select).toContain('channel:channels!inner(slug)')
		expect(select).toContain('track:tracks!inner(')
		// A track is in one channel, so track_id makes the order total
		expect(url.searchParams.get('order')).toBe('created_at.desc,track_id.desc')
		expect(url.searchParams.get('limit')).toBe('1')
		expect(url.searchParams.get('offset')).toBe('0')
	})

	test('--limit 1000 is still one request', async () => {
		const requests = fakeDatabase([[]])
		await listTracks({sort: 'added', limit: 1000})
		expect(requests).toHaveLength(1)
		expect(requests[0].searchParams.get('limit')).toBe('1000')
	})

	test('refuses limits outside 1 to 1000 before asking the server', async () => {
		const requests = fakeDatabase()
		for (const limit of [0, -1, 1.5, 1001, Number.NaN]) {
			for (const sort of ['created', 'added']) {
				await expect(listTracks({limit, sort})).rejects.toThrow('1 to 1000')
			}
		}
		await expect(trackList.run(['--limit', '5000'])).rejects.toThrow(
			'1 to 1000'
		)
		expect(requests).toHaveLength(0)
	})

	test('refuses --tag, which would filter the whole catalog here', async () => {
		const requests = fakeDatabase()
		await expect(trackList.run(['--tag', 'jazz'])).rejects.toThrow(
			'--tag needs --channel'
		)
		expect(requests).toHaveLength(0)
	})

	test('refuses unknown sorts', async () => {
		const requests = fakeDatabase()
		await expect(listTracks({sort: 'updated'})).rejects.toThrow('Unknown sort')
		expect(requests).toHaveLength(0)
	})
})

describe('--sort added', () => {
	test('orders by when a track was added, keeping when it was made', async () => {
		fakeDatabase([
			[
				link('2026-12-04T10:00:00+00:00', {
					id: 'old',
					slug: 'new-home',
					created_at: '2015-01-01T00:00:00+00:00'
				}),
				link('2026-12-03T10:00:00+00:00', {
					id: 'fresh',
					created_at: '2026-12-03T09:59:59+00:00'
				})
			]
		])
		const tracks = await listTracks({sort: 'added', limit: 2})
		expect(tracks.map((t) => t.id)).toEqual(['old', 'fresh'])
		expect(tracks[0]).toMatchObject({
			slug: 'new-home',
			created_at: '2015-01-01T00:00:00+00:00',
			added_at: '2026-12-04T10:00:00+00:00'
		})
	})

	test('nothing visible gives an empty list', async () => {
		fakeDatabase([[]])
		expect(await listTracks({sort: 'added', limit: 1})).toEqual([])
	})

	test('with --channel, filters links by channel id and reads the channel to its end', async () => {
		const page = (n, from) =>
			Array.from({length: n}, (_, i) =>
				link(new Date(Date.UTC(2026, 0, 1) - (from + i) * 1000).toISOString(), {
					id: `t${from + i}`
				})
			)
		const requests = fakeDatabase([page(1000, 0), page(3, 1000)])
		const tracks = await listTracks({channelSlugs: ['oskar'], sort: 'added'})
		expect(tracks).toHaveLength(1003)
		const links = reads(requests, 'channel_track')
		expect(links.map((u) => u.searchParams.get('offset'))).toEqual([
			'0',
			'1000'
		])
		// The link table's (channel_id, created_at) index, not a filter on the join
		expect(links[0].searchParams.get('channel_id')).toBe('in.(id-oskar)')
		expect(links[0].searchParams.get('channel.slug')).toBeNull()
	})

	test('with --channel and --limit, asks the server for that many', async () => {
		const requests = fakeDatabase([[]])
		await listTracks({channelSlugs: ['oskar'], sort: 'added', limit: 5})
		const links = reads(requests, 'channel_track')
		expect(links).toHaveLength(1)
		expect(links[0].searchParams.get('limit')).toBe('5')
	})

	test('with --channel, refuses limits below 1', async () => {
		const requests = fakeDatabase()
		await expect(
			listTracks({channelSlugs: ['oskar'], limit: 0})
		).rejects.toThrow('--limit')
		expect(requests).toHaveLength(0)
	})
})

// Against the live database, as the other data tests are. Small reads only.
describe('live', () => {
	test('without --channel gives at most 10 tracks, newest first', async () => {
		const tracks = await listTracks({})
		expect(tracks.length).toBeGreaterThan(0)
		expect(tracks.length).toBeLessThanOrEqual(10)
		const times = tracks.map((t) => t.created_at)
		expect(times).toEqual([...times].sort().reverse())
	})

	test('--sort added gives the newest link whose channel is public', async () => {
		const [latest] = await listTracks({sort: 'added', limit: 1})
		// The same links without the inner join: hidden channels come back as null
		const {data, error} = await sdk.supabase
			.from('channel_track')
			.select('created_at, track_id, channel:channels(slug)')
			.order('created_at', {ascending: false})
			.order('track_id', {ascending: false})
			.limit(50)
		if (error) throw error
		const visible = data.find((row) => row.channel)
		expect(latest.id).toBe(visible.track_id)
		expect(latest.slug).toBe(visible.channel.slug)
		expect(latest.added_at).toBe(visible.created_at)
	})
})
