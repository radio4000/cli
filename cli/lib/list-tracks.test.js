import {afterEach, expect, test} from 'bun:test'
import {sdk} from '@radio4000/sdk'
import trackList from '../commands/track/list.js'
import {listTracks} from './data.js'

// Answers the database requests with the given pages, in order, and records
// them. Channel lookups always find the channel.
const realFetch = sdk.supabase.rest.fetch
afterEach(() => {
	sdk.supabase.rest.fetch = realFetch
})

function fakeDatabase(pages) {
	const requests = []
	sdk.supabase.rest.fetch = async (input) => {
		const url = new URL(input)
		requests.push(url)
		const slug = url.searchParams.get('slug')?.slice(3)
		const body = url.pathname.endsWith('/channels_with_tracks')
			? {id: `id-${slug}`, slug, name: 'x'}
			: (pages.shift() ?? [])
		return new Response(JSON.stringify(body), {
			status: 200,
			headers: {'content-type': 'application/json'}
		})
	}
	return requests
}

const track = (id, created_at) => ({
	id,
	slug: 'oskar',
	title: `Song ${id}`,
	description: 'desc',
	url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
	created_at,
	updated_at: created_at
})

test('--channel text output is unchanged: no channel or date line', async () => {
	fakeDatabase([
		[
			track('b', '2026-01-02T00:00:00+00:00'),
			track('a', '2026-01-01T00:00:00+00:00')
		]
	])
	const out = await trackList.run(['--channel', 'oskar', '--format', 'text'])
	expect(out).toBe(
		[
			'Showing 2 tracks:',
			'Song b\ndesc\n  https://www.youtube.com/watch?v=aaaaaaaaaaa',
			'Song a\ndesc\n  https://www.youtube.com/watch?v=aaaaaaaaaaa'
		].join('\n')
	)
})

test('--sort added pages past 1000 and stops at a short page', async () => {
	const page = (n, from) =>
		Array.from({length: n}, (_, i) => ({
			added_at: new Date(
				Date.UTC(2026, 0, 1) - (from + i) * 1000
			).toISOString(),
			channel: {slug: 'oskar'},
			track: track(`t${from + i}`, '2020-01-01T00:00:00+00:00')
		}))
	const requests = fakeDatabase([page(1000, 0), page(3, 1000)])
	const tracks = await listTracks({
		channelSlugs: ['oskar'],
		sort: 'added',
		limit: 1500
	})
	expect(tracks).toHaveLength(1003)
	const links = requests.filter((u) => u.pathname.endsWith('/channel_track'))
	expect(links.map((u) => u.searchParams.get('offset'))).toEqual(['0', '1000'])
	expect(links[1].searchParams.get('limit')).toBe('500')
})
