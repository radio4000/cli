import {
	catalogLimit,
	checkTrackLimit,
	listTracks,
	trackSorts
} from '../../lib/data.js'
import {toJSON, trackToM3U, trackToSQL} from '../../lib/formatters.js'
import {filterTracksByTags} from '../../lib/tags.js'
import {parse} from '../../utils.js'

// showSource adds which channel and when, for lists that mix channels or
// order by when a track was added. Otherwise the output is as before.
function formatTrackSummary(tracks, limit, showSource) {
	const totalCount = tracks.length
	const displayLimit = limit || 10
	const displayTracks = tracks.slice(0, displayLimit)

	const lines = []

	if (totalCount > 0) {
		const showing = Math.min(displayLimit, totalCount)
		const trackWord = totalCount !== 1 ? 'tracks' : 'track'

		if (totalCount > displayLimit) {
			lines.push(`Showing ${showing} of ${totalCount} ${trackWord}:`)
		} else {
			lines.push(`Showing ${showing} ${trackWord}:`)
		}

		displayTracks.forEach((track) => {
			// Format single track inline (title + description + url)
			let line = `${track.title}\n${track.description}\n  ${track.url}`
			if (showSource || track.added_at) {
				const when = track.added_at
					? `added ${track.added_at}`
					: `created ${track.created_at}`
				line += `\n  @${track.slug}, ${when}`
			}
			lines.push(line)
		})
	}

	return lines.join('\n')
}

export default {
	description:
		'List the newest tracks of channel(s), or of all public channels without --channel',

	options: {
		channel: {
			type: 'string',
			multiple: true,
			description:
				'Channel slug(s) to list tracks from (default: all public channels)'
		},
		tag: {
			type: 'string',
			multiple: true,
			description:
				'Filter by tag(s) (comma-separated or multiple --tag flags). Needs --channel'
		},
		'match-all': {
			type: 'boolean',
			default: false,
			description: 'Require all tags instead of any tag'
		},
		sort: {
			type: 'string',
			default: 'created',
			description: `Newest first by: ${trackSorts.join(', ')}, with or without --channel. created is when the track was made; added is when it was added to its channel (adds added_at)`
		},
		limit: {
			type: 'number',
			description: `Limit number of results, a whole number from 1 (without --channel: default ${catalogLimit.default}, max ${catalogLimit.max})`
		},
		format: {
			type: 'string',
			description:
				'Output format: text, json, sql, m3u (auto: tty=text, pipe=json)'
		}
	},

	async run(argv) {
		const {values} = parse(argv, this.options)

		const channelSlugs = values.channel
			? Array.isArray(values.channel)
				? values.channel
				: [values.channel]
			: []

		// Default to text for TTY (human), json when piped (machine)
		const isTTY = Boolean(process.stdout.isTTY)
		const format = values.format || (isTTY ? 'text' : 'json')

		const tags = values.tag
			? Array.isArray(values.tag)
				? values.tag
				: [values.tag]
			: null
		const matchAll = values['match-all'] || false
		if (tags && channelSlugs.length === 0) {
			throw new Error(
				'--tag needs --channel. To search all channels: r4 search #tag'
			)
		}
		// Checked here too: with --tag the limit is applied after filtering
		checkTrackLimit(values.limit, channelSlugs.length === 0)

		// Fetch all tracks from channel(s), don't apply limit yet if filtering by tags
		let tracks = await listTracks({
			channelSlugs,
			sort: values.sort,
			limit: tags ? undefined : values.limit
		})

		// Filter by tags if specified
		if (tags && tags.length > 0) {
			tracks = filterTracksByTags(tracks, tags, matchAll)
			// Apply limit after filtering
			if (values.limit) {
				tracks = tracks.slice(0, values.limit)
			}
		}

		// Handle empty results for text format
		if (format === 'text' && tracks.length === 0) {
			if (tags) {
				const tagLogic = matchAll ? 'all of' : 'any of'
				return `No tracks found with ${tagLogic}: ${tags.join(', ')}`
			}
			return 'No tracks found'
		}

		// Format based on requested format
		if (format === 'text') {
			return formatTrackSummary(tracks, values.limit, channelSlugs.length === 0)
		}
		if (format === 'sql') {
			return trackToSQL(tracks)
		}
		if (format === 'm3u') {
			return trackToM3U(tracks)
		}
		return toJSON(tracks)
	},

	examples: [
		'r4 track list --sort added --limit 1',
		'r4 track list --limit 20',
		'r4 track list --channel ko002',
		'r4 track list --channel ko002 --sort added',
		'r4 track list --channel ko002 --limit 20',
		'r4 track list --channel ko002 --format json',
		'r4 track list --channel ko002 --format sql',
		'r4 track list --channel ko002 --format m3u',
		'r4 track list --channel ko002 --format m3u | mpv --playlist=-',
		'r4 track list --channel ko002 --channel oskar',
		'r4 track list --channel ko002 --tag jazz',
		'r4 track list --channel ko002 --tag jazz --tag ambient',
		'r4 track list --channel ko002 --tag jazz,ambient,drone',
		'r4 track list --channel ko002 --tag house --tag techno --match-all'
	]
}
