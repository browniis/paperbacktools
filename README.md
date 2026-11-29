# Paperback Tools

Extensions for Paperback 0.8 and compatible clients. Add the repository to Paperback from [Paperback Tools on GitHub Pages](https://browniis.github.io/paperbacktools/).

## Kava

Kava reads manga and comics from [Kavita](https://www.kavitareader.com/). It is licensed under the [BSD 2-Clause License](LICENSE).

## Requirements
- 0.8 or newer version of Paperback
- Stable version of Kavita (Tested with [linuxserver/kavita](https://docs.linuxserver.io/images/docker-kavita))


## Setting up Page Size
Set the page size in Kava’s settings. The default is 40. The original extension recommends 20 for iOS and 40 for iPadOS.

## Limitations

- Each series you want to track have to be added to a collection and track list.
- Tracking only works when you read the comic in the viewer (does not work with mark as read).

## AniList (Paperback Tools)

This tracker reads and updates manga entries on AniList. Its Paperback source ID is `AniListTools`. Sign in and link titles in this tracker when switching from the official extension. Existing AniList entries stay on your AniList account.

The tracker form shows progress from AniList and lets you edit membership in your AniList custom manga lists. The tracker supplies chapter and volume totals to Paperback for linked titles. Paperback’s extension API provides no way for a tracker to mark local chapters read or rebuild reading history from those totals.

Forked from the [official Paperback AniList tracker at commit `89853d7`](https://github.com/Paperback-iOS/extensions/tree/89853d7f63328744a67d5ddde8b548671e6f804d/src/Anilist) by Faizan Durrani and Netsky. The fork is licensed under [GPL-3.0-or-later](src/AniListTools/includes/LICENSE). Its [source code](src/AniListTools/) is included in this repository.
