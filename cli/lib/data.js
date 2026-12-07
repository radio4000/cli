import {sdk} from '@radio4000/sdk'
import * as config from './config.js'
import pLimit from './p-limit-custom.js'
import {channelSchema, trackColumns, trackSchema} from './schema.js'

// ===== HELPERS =====

const channelNotFound = (slugs) => {
	const error = new Error(
		`Channel${slugs.length > 1 ? 's' : ''} not found: ${slugs.join(', ')}`
	)
	error.code = 'CHANNEL_NOT_FOUND'
	error.statusCode = 404
	return error
}

// ===== AUTH HELPERS =====

export async function requireAuth() {
	const data = await config.load()
	const session = data.auth?.session

	if (!session) {
		throw new Error('Authentication required. Run: r4 auth login')
	}

	// Set the session in SDK
	await sdk.supabase.auth.setSession({
		access_token: session.access_token,
		refresh_token: session.refresh_token
	})

	return session.access_token
}

// ===== CHANNEL OPERATIONS =====

// Same sorts as the web app. Sorted server-side so it reaches past the 1000-row cap.
export const channelSorts = {
	updated: {column: 'latest_track_at', ascending: false},
	created: {column: 'created_at', ascending: false},
	tracks: {column: 'track_count', ascending: false},
	name: {column: 'name', ascending: true}
}

export async function listChannels(options = {}) {
	const sort = channelSorts[options.sort ?? 'updated']
	const ascending = options.reverse ? !sort.ascending : sort.ascending
	let query = sdk.supabase
		.from('channels_with_tracks')
		.select('*')
		.order(sort.column, {ascending, nullsFirst: false})
	if (options.limit) query = query.limit(options.limit)
	const {data, error} = await query
	if (error) throw error
	return data.map((ch) => channelSchema.parse(ch))
}

export async function getChannel(slug) {
	const {data, error} = await sdk.channels.readChannel(slug)
	if (error) throw error
	return channelSchema.parse(data)
}

export async function createChannel(data) {
	await requireAuth()
	const {data: channel, error} = await sdk.channels.createChannel(data)
	if (error) throw error
	return channelSchema.parse(channel)
}

export async function updateChannel(slug, updates) {
	await requireAuth()
	const channel = await getChannel(slug)

	const {error} = await sdk.channels.updateChannel(channel.id, updates)
	if (error) throw error

	// Fetch the updated channel since updateChannel doesn't return the full object
	return await getChannel(slug)
}

export async function deleteChannel(slug) {
	await requireAuth()
	const channel = await getChannel(slug)

	const {data, error} = await sdk.channels.deleteChannel(channel.id)
	if (error) throw error
	return data
}

export async function createChannelBackup(slug) {
	const {data, error} = await sdk.channels.createChannelBackup(slug)
	if (error) throw error
	return data
}

// ===== TRACK OPERATIONS =====

// created: when the track was made. added: when it was added to its channel.
export const trackSorts = ['created', 'added']

export const catalogLimit = {default: 10, max: 1000}

export function checkTrackLimit(limit, global) {
	if (limit === undefined) return
	const max = global ? catalogLimit.max : Infinity
	if (!Number.isInteger(limit) || limit < 1 || limit > max) {
		throw new Error(
			global
				? `--limit must be a whole number from 1 to ${max} without --channel`
				: '--limit must be a whole number from 1'
		)
	}
}

/**
 * Tracks, newest first, of the given channels or of all public channels.
 * @param {{channelSlugs?: string[], limit?: number, sort?: 'created' | 'added'}} options
 */
export async function listTracks({
	channelSlugs = [],
	sort = 'created',
	limit
} = {}) {
	if (!trackSorts.includes(sort)) {
		throw new Error(`Unknown sort: ${sort}. Use ${trackSorts.join(' or ')}.`)
	}
	const global = channelSlugs.length === 0
	if (global) limit ??= catalogLimit.default
	checkTrackLimit(limit, global)
	if (!global) await requireChannels(channelSlugs)

	// added reads the links, whose created_at is when a track was added.
	const added = sort === 'added'
	const pageSize = 1000
	const tracks = []
	while (true) {
		const size = Math.min(pageSize, (limit ?? Infinity) - tracks.length)
		let query = added
			? sdk.supabase
					.from('channel_track')
					.select(
						`added_at:created_at, channel:channels!inner(slug), track:tracks!inner(${trackColumns})`
					)
			: sdk.supabase.from('channel_tracks').select(`${trackColumns},slug`)
		if (!global) {
			query = query.in(added ? 'channel.slug' : 'slug', channelSlugs)
		}
		const {data, error} = await query
			.order('created_at', {ascending: false})
			.order(added ? 'track_id' : 'id', {ascending: false})
			.range(tracks.length, tracks.length + size - 1)
		if (error) throw error
		for (const row of data) {
			tracks.push(
				added
					? {
							...trackSchema.parse({...row.track, slug: row.channel.slug}),
							added_at: row.added_at
						}
					: trackSchema.parse(row)
			)
		}
		if (data.length < size || tracks.length === limit) return tracks
	}
}

async function requireChannels(channelSlugs) {
	const missing = []
	await Promise.all(
		channelSlugs.map(async (slug) => {
			const {data, error} = await sdk.channels.readChannel(slug)
			if (error || !data) missing.push(slug)
		})
	)
	if (missing.length) throw channelNotFound(missing)
}

export async function getTrack(id) {
	const {data, error} = await sdk.tracks.readTrack(id)
	if (error) throw error
	return trackSchema.parse(data)
}

export async function createTrack(data) {
	await requireAuth()

	const channelId =
		data.channel_id || (data.slug ? (await getChannel(data.slug)).id : null)
	if (!channelId) throw new Error('channel_id or channel slug required')

	const {data: track, error} = await sdk.tracks.createTrack(channelId, data)
	if (error) throw error

	// Fetch the created track since createTrack returns from tracks table, not channel_tracks view
	return await getTrack(track.id)
}

export async function updateTrack(id, updates) {
	await requireAuth()

	const {error} = await sdk.tracks.updateTrack(id, updates)
	if (error) throw error

	// Fetch the updated track since updateTrack doesn't return the full object
	return await getTrack(id)
}

// Authenticates once and skips the re-fetch, so it stays fast for hundreds of tracks
export async function setPlaybackErrors(updates) {
	await requireAuth()
	const limit = pLimit(5)
	await Promise.all(
		updates.map(({id, playback_error}) =>
			limit(async () => {
				const {error} = await sdk.tracks.updateTrack(id, {playback_error})
				if (error) throw error
			})
		)
	)
}

export async function deleteTrack(id) {
	await requireAuth()

	const {data, error} = await sdk.tracks.deleteTrack(id)
	if (error) throw error
	return data
}

/** @param {string} query */
export async function searchChannels(query, options = {}) {
	// Channels have no tags; search their text, dropping the # or @
	const text = query.replace(/(^|\s)[#@]/g, '$1')
	const {data, error} = await sdk.search.searchChannels(text, {
		limit: options.limit
	})
	if (error) throw new Error(error.message)
	return data.channels.map((ch) => channelSchema.parse(ch))
}

/**
 * Same grammar as radio4000.com search: @slug, #tag, mention:@slug, words.
 * Every part narrows the result. The database does the matching.
 * @param {string} query
 */
export async function searchTracks(query, options = {}) {
	const {data, error} = await sdk.search.searchTracks(query, {
		limit: options.limit
	})
	if (error) throw new Error(error.message)
	return data.tracks.map((t) => trackSchema.parse(t))
}

export async function searchAll(query, options = {}) {
	const [channels, tracks] = await Promise.all([
		searchChannels(query, options),
		searchTracks(query, options)
	])
	return {channels, tracks}
}
