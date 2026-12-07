import {sdk} from '@radio4000/sdk'
import * as config from './config.js'
import pLimit from './p-limit-custom.js'
import {channelSchema, trackSchema} from './schema.js'

// ===== HELPERS =====

const takeMaybe = (limit) => (items) => (limit ? items.slice(0, limit) : items)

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

// created: when the track row was made. added: when it was linked to its
// channel. Usually a moment apart; they differ for a track linked later.
export const trackSorts = ['created', 'added']

// Without --channel a list reads the whole public catalog, so the server
// always gets a limit.
export const catalogLimit = {default: 10, max: 1000}

// The database answers at most 1000 rows per request.
const pageSize = 1000

// Track columns, without the search index (fts) that the schema drops anyway.
const trackColumns =
	'id,title,url,description,discogs_url,tags,mentions,duration,playback_error,provider,media_id,created_at,updated_at'

/**
 * Throws unless limit is undefined or a whole number from 1, at most
 * catalogLimit.max when global (no --channel).
 */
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
 * Tracks, newest first. With channelSlugs, those channels' tracks; without,
 * the public catalog. Channels the reader can't see (quarantined) are left
 * out by the database. Both sorts work either way: with channelSlugs,
 * created is the existing channel listing, added reads the links.
 * @param {{channelSlugs?: string[], limit?: number, sort?: 'created' | 'added'}} options
 */
export async function listTracks(options = {}) {
	const {channelSlugs, sort = 'created'} = options
	if (!trackSorts.includes(sort)) {
		throw new Error(`Unknown sort: ${sort}. Use ${trackSorts.join(' or ')}.`)
	}
	const global = !channelSlugs?.length
	const limit = options.limit ?? (global ? catalogLimit.default : undefined)
	checkTrackLimit(limit, global)
	if (global) {
		return sort === 'added'
			? listAddedTracks({limit})
			: listCreatedTracks(limit)
	}
	const channels = await requireChannels(channelSlugs)
	return sort === 'added'
		? listAddedTracks({channelIds: channels.map((c) => c.id), limit})
		: listChannelTracks(channelSlugs, limit)
}

async function requireChannels(channelSlugs) {
	const missing = []
	const channels = await Promise.all(
		channelSlugs.map(async (slug) => {
			const {data, error} = await sdk.channels.readChannel(slug)
			if (error || !data) missing.push(slug)
			return data
		})
	)
	if (missing.length) throw channelNotFound(missing)
	return channels
}

async function listChannelTracks(channelSlugs, maxItems) {
	const rawTracks = await Promise.all(
		channelSlugs.map(async (slug) => {
			const {data, error} = await sdk.channels.readChannelTracks(slug)
			if (error) throw error
			return data
		})
	).then((results) => results.flat())

	const tracks = rawTracks.map((t) => trackSchema.parse(t))
	tracks.sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
	return takeMaybe(maxItems)(tracks)
}

// One request. Ordered and limited by the server on tracks.created_at; the id
// breaks ties.
async function listCreatedTracks(limit) {
	const {data, error} = await sdk.supabase
		.from('channel_tracks')
		.select(`${trackColumns},slug`)
		.order('created_at', {ascending: false})
		.order('id', {ascending: false})
		.limit(limit)
	if (error) throw error
	return data.map((t) => trackSchema.parse(t))
}

/**
 * Reads the channel_track links: their created_at is when a track was added
 * to a channel, returned as added_at. A track is in one channel, so track_id
 * breaks ties. Channels are filtered by id on the link table (indexed), and
 * the inner join to channels drops links the reader can't see before the limit.
 * Without a limit, pages through the given channels until the end.
 */
async function listAddedTracks({channelIds, limit}) {
	const tracks = []
	while (true) {
		const size = Math.min(pageSize, (limit ?? Infinity) - tracks.length)
		let query = sdk.supabase
			.from('channel_track')
			.select(
				`added_at:created_at, channel:channels!inner(slug), track:tracks!inner(${trackColumns})`
			)
		if (channelIds) query = query.in('channel_id', channelIds)
		const {data, error} = await query
			.order('created_at', {ascending: false})
			.order('track_id', {ascending: false})
			.range(tracks.length, tracks.length + size - 1)
		if (error) throw error
		for (const row of data) {
			tracks.push({
				...trackSchema.parse({...row.track, slug: row.channel.slug}),
				added_at: row.added_at
			})
		}
		if (data.length < size || tracks.length === limit) return tracks
	}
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
