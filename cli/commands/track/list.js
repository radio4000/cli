import {listTracks} from '../../lib/data.js'
import {toJSON, trackToM3U, trackToSQL} from '../../lib/formatters.js'
import {filterTracksByTags} from '../../lib/tags.js'
import {parse} from '../../utils.js'

// Columns of the channel_tracks view to sort by
const sorts = ['created_at', 'updated_at']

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
			let line = `${track.title}\n${track.description}\n  ${track.url}`
			if (showSource) {
				line += `\n  @${track.slug}, created ${track.created_at}`
			}
			lines.push(line)
		})
	}

	return lines.join('\n')
}

export default {
	description:
		'List tracks of channel(s), or of all channels without --channel',

	options: {
		channel: {
			type: 'string',
			multiple: true,
			description: 'Channel slug(s) to list tracks from (default: all channels)'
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
			default: 'created_at',
			description: `Column to sort by, descending: ${sorts.join(', ')}`
		},
		limit: {
			type: 'number',
			description:
				'Limit number of results, a whole number from 1 (without --channel: default 10, max 1000)'
		},
		format: {
			type: 'string',
			description:
				'Output format: text, json, sql, m3u (auto: tty=text, pipe=json)'
		}
	},

	async run(argv) {
		const {values} = parse(argv, this.options)

		const channelSlugs = values.channel ?? []

		// Default to text for TTY (human), json when piped (machine)
		const isTTY = Boolean(process.stdout.isTTY)
		const format = values.format || (isTTY ? 'text' : 'json')

		const tags = values.tag ?? null
		const matchAll = values['match-all'] || false
		if (tags && channelSlugs.length === 0) {
			throw new Error(
				'--tag needs --channel. To search all channels: r4 search #tag'
			)
		}
		if (!sorts.includes(values.sort)) {
			throw new Error(`--sort must be one of: ${sorts.join(', ')}`)
		}
		const max = channelSlugs.length ? Infinity : 1000
		const {limit} = values
		if (
			limit !== undefined &&
			(!Number.isInteger(limit) || limit < 1 || limit > max)
		) {
			throw new Error(
				channelSlugs.length
					? '--limit must be a whole number from 1'
					: '--limit must be a whole number from 1 to 1000 without --channel'
			)
		}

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
		'r4 track list --limit 20',
		'r4 track list --sort updated_at --limit 20',
		'r4 track list --channel ko002',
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
