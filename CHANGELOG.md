# Changelog

## Unreleased

- `r4 track list` without `--channel` lists the newest tracks across all public channels (10 by default, at most 1000)
- `r4 track list --sort added` lists tracks by when they were added to a channel, which differs from when the track was made for a track added to a channel later. Each track gets an `added_at` field. The default stays `--sort created`.
- `r4 track list --channel` returns all tracks of channels with more than 4000; it stopped at 4000

## 2.4.0

- `r4 auth login --password` signs in without a prompt, for scripts
- `r4 search` finds the same results as radio4000.com
- `r4 download --mark-broken --dry-run` checks for broken videos without marking them

## 2.3.1

- `r4 download --upgrade` stops on rate limits and skips tracks it already knows have no better format

## 2.3.0

- Downloads 256kbps audio with YouTube Premium, and `--upgrade` replaces existing lower-quality files
- `r4 channel list` sorts by updated, created, tracks or name

## 2.2.0

- `r4 download` can mark vanished videos as broken, so they show up in doctor
- Fixed the outdated `r4 schema` command

## 2.1.3

- Fixed `r4 track create` and `r4 channel create`

## 2.1.2

- Added `r4 channel backup <slug>`
- Downloads write a `download.json` alongside the files, with `--backup-file` and `--base-url`
- Fixed track search with #hashtags

## 2.1.1

- Fixed `r4 track list --channel`

## 2.1.0

- Removed Firebase (v1) support
- Tracks use the new provider and media id fields
- Condensed the default help
- Tracks list newest first by default
- Channels include when their latest track was added
- Fixed v2 channels missing from view and list

## 2.0.2

Fix the 2.0.0 release..

## 2.0.0

Complete rewrite

## 1.0.0

From 2018-2023 this was the version.


