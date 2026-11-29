// Forked from Paperback-iOS/extensions. See includes/LICENSE and the repository README.
import {
    BadgeColor,
    ContentRating,
    DUIForm,
    PagedResults,
    SearchRequest,
    DUISection,
    SourceInfo,
    Request,
    Response,
    TrackerActionQueue,
    Searchable,
    MangaProgressProviding,
    SourceManga,
    MangaProgress,
    SourceIntents
} from '@paperback/types'

import {
    deleteMangaProgressMutation,
    getMangaProgressQuery,
    getMangaQuery,
    GraphQLQuery,
    SaveMangaProgressVariables,
    saveMangaProgressMutation,
    searchMangaQuery,
    userProfileQuery
} from './models/graphql-queries'

import * as AnilistUser from './models/anilist-user'
import * as AnilistPage from './models/anilist-page'
import * as AnilistManga from './models/anilist-manga'
import { parseAniListData } from './models/anilist-result'

import {
    getDefaultStatus,
    getDefaultPrivate,
    getDefaultHideFromStatusLists,
    trackerSettings
} from './AlSettings'

const ANILIST_GRAPHQL_ENDPOINT = 'https://graphql.anilist.co/'

type EntryFormValues = Required<Omit<SaveMangaProgressVariables, 'id' | 'mediaId' | 'status'>> & { status: string[] }

export const AniListToolsInfo: SourceInfo = {
    name: 'AniList (Paperback Tools)',
    author: 'browniis, Faizan Durrani & Netsky',
    authorWebsite: 'https://github.com/browniis/paperbacktools#anilist-paperback-tools',
    contentRating: ContentRating.EVERYONE,
    icon: 'icon.png',
    version: '1.2.1',
    description: 'Track manga progress and ratings on AniList and manage your AniList custom lists in Paperback.',
    websiteBaseURL: 'https://anilist.co',
    sourceTags: [{ text: 'Tracker', type: BadgeColor.BLUE }],
    intents: SourceIntents.MANGA_TRACKING | SourceIntents.SETTINGS_UI
}

export class AniListTools implements Searchable, MangaProgressProviding {
    stateManager = App.createSourceStateManager();

    requestManager = App.createRequestManager({
        requestsPerSecond: 2.5,
        requestTimeout: 20_000,
        interceptor: {
            // Authorization injector
            interceptRequest: async (request: Request): Promise<Request> => {
                const accessToken = await this.accessToken.get()
                request.headers = {
                    ...(request.headers ?? {}),
                    ...({
                        'content-type': 'application/json',
                        'accept': 'application/json'
                    }),
                    ...(accessToken != null ? {
                        'authorization': `Bearer ${accessToken}`
                    } : {})
                }
                return request
            },
            interceptResponse: async (response: Response): Promise<Response> => {
                return response
            }
        }
    });

    private async query<Data>(data: GraphQLQuery, priority = 1): Promise<Data> {
        const response = await this.requestManager.schedule(App.createRequest({
            url: ANILIST_GRAPHQL_ENDPOINT,
            method: 'POST',
            data
        }), priority)
        if (response.status < 200 || response.status >= 300) {
            throw new Error(`AniList request failed (HTTP ${response.status})`)
        }
        return parseAniListData<Data>(response.data)
    }

    private async saveProgress(variables: SaveMangaProgressVariables, priority = 1): Promise<number> {
        const result = await this.query<{ SaveMediaListEntry?: { id?: number } }>(saveMangaProgressMutation(variables), priority)
        if (!result.SaveMediaListEntry?.id) throw new Error('AniList did not save the entry')
        return result.SaveMediaListEntry.id
    }

    accessToken = {
        get: async (): Promise<string | undefined> => {
            return this.stateManager.keychain.retrieve('access_token') as Promise<string | undefined>
        },
        set: async (token: string | undefined): Promise<void> => {
            await this.stateManager.keychain.store('access_token', token)
            await this.userInfo.refresh()
        },
        isValid: async (): Promise<boolean> => {
            return (await this.accessToken.get()) != null
        }
    };

    userInfo = {
        get: async (): Promise<AnilistUser.Viewer | undefined> => {
            return this.stateManager.retrieve('userInfo') as Promise<AnilistUser.Viewer | undefined>
        },
        isLoggedIn: async (): Promise<boolean> => {
            return (await this.userInfo.get()) != null
        },
        refresh: async (): Promise<void> => {
            const accessToken = await this.accessToken.get()
            if (accessToken == null) {
                return this.stateManager.store('userInfo', undefined)
            }
            const { Viewer: userInfo } = await this.query<AnilistUser.Result>(userProfileQuery(), 0)
            await this.stateManager.store('userInfo', userInfo)
        }
    };

    async getSearchResults(query: SearchRequest, metadata: unknown): Promise<PagedResults> {
        const pageInfo = metadata as AnilistPage.PageInfo | undefined
        // If there are no more results, we don't want to make extra calls to Anilist
        if (pageInfo?.hasNextPage === false) {
            return App.createPagedResults({ results: [], metadata: pageInfo })
        }

        const nextPage = (pageInfo?.currentPage ?? 0) + 1
        const { Page: anilistPage } = await this.query<AnilistPage.Result>(searchMangaQuery(nextPage, query.title ?? ''))

        return App.createPagedResults({
            results: anilistPage?.media.map(manga => App.createPartialSourceManga({
                image: manga.coverImage.large ?? '',
                title: manga.title.userPreferred,
                mangaId: manga.id.toString(),
                subtitle: undefined
            })) ?? [],
            metadata: anilistPage?.pageInfo
        })
    }

    async getMangaProgress(mangaId: string): Promise<MangaProgress | undefined> {
        if (!(await this.accessToken.isValid())) return undefined
        const mediaId = Number(mangaId)
        if (!Number.isInteger(mediaId) || mediaId <= 0) return undefined
        const { Media } = await this.query<AnilistManga.Result>(getMangaProgressQuery(mediaId))
        if (Media?.id !== mediaId) return undefined
        const entry = Media?.mediaListEntry
        if (!entry) return undefined

        return App.createMangaProgress({
            mangaId,
            lastReadChapterNumber: entry.progress ?? 0,
            lastReadVolumeNumber: entry.progressVolumes ?? undefined,
            trackedListName: entry.status ? this.formatStatus(entry.status) : undefined,
            userRating: entry.score ?? undefined
        })
    }

    async getMangaProgressManagementForm(mangaId: string): Promise<DUIForm> {
        let entryId: number | undefined
        let initial: EntryFormValues | undefined
        let draft: EntryFormValues | undefined
        let customLists: string[] = []
        const bind = <Key extends keyof EntryFormValues>(key: Key) => App.createDUIBinding({
            get: async () => draft?.[key],
            set: async (value: EntryFormValues[Key]) => {
                if (draft) draft[key] = value
            }
        })

        return App.createDUIForm({
            sections: async () => {
                await this.userInfo.refresh()
                const user = await this.userInfo.get()
                if (user == null) {
                    return [
                        App.createDUISection({
                            id: 'notLoggedInSection',
                            isHidden: false,
                            rows: async () => [
                                App.createDUILabel({
                                    id: 'notLoggedIn',
                                    label: 'Not Logged In'
                                })
                            ]
                        })
                    ]
                }

                const { Media: anilistManga } = await this.query<AnilistManga.Result>(getMangaProgressQuery(Number(mangaId)))
                if (!anilistManga || anilistManga.id !== Number(mangaId)) {
                    throw new Error(`Unable to find Manga on Anilist with id ${mangaId}`)
                }

                const entry = anilistManga.mediaListEntry
                const [defaultStatus, defaultPrivate, defaultHidden] = await Promise.all([
                    getDefaultStatus(this.stateManager),
                    getDefaultPrivate(this.stateManager),
                    getDefaultHideFromStatusLists(this.stateManager),
                ])
                entryId = entry?.id
                customLists = user.mediaListOptions?.mangaList?.customLists ?? []
                initial = {
                    status: entry?.status ? [entry.status] : defaultStatus,
                    progress: entry?.progress ?? 0,
                    progressVolumes: entry?.progressVolumes ?? 0,
                    repeat: entry?.repeat ?? 0,
                    score: entry?.score ?? 0,
                    notes: entry?.notes ?? '',
                    private: entry?.private ?? (defaultPrivate.includes('ALWAYS') || (defaultPrivate.includes('ADULTONLY') && Boolean(anilistManga.isAdult))),
                    hiddenFromStatusLists: entry?.hiddenFromStatusLists ?? (defaultHidden.includes('ALWAYS') || (defaultHidden.includes('ADULTONLY') && Boolean(anilistManga.isAdult))),
                    customLists: customLists.filter(name => entry?.customLists?.[name] === true),
                }
                draft = { ...initial, status: [...initial.status], customLists: [...initial.customLists] }

                return [
                    App.createDUISection({
                        id: 'userInfo',
                        isHidden: false,
                        rows: async () => [
                            App.createDUIHeader({
                                id: 'header',
                                imageUrl: user.avatar?.large || '',
                                title: user.name ?? 'NOT LOGGED IN',
                                subtitle: ''
                            })
                        ]
                    }),
                    // Static items
                    App.createDUISection({
                        id: 'information',
                        header: 'Information',
                        isHidden: false,
                        rows: async () => [
                            // This allows us to get the id when the form is submitted
                            ...(anilistManga.mediaListEntry != null ? [App.createDUILabel({
                                id: 'id',
                                label: 'Entry ID',
                                value: anilistManga.mediaListEntry?.id?.toString()
                            })] : []),
                            App.createDUILabel({
                                id: 'mediaId',
                                label: 'Manga ID',
                                value: anilistManga.id?.toString()
                            }),
                            App.createDUILabel({
                                id: 'mangaTitle',
                                label: 'Title',
                                value: anilistManga.title?.userPreferred ?? 'N/A'
                            }),
                            App.createDUILabel({
                                id: 'mangaPopularity',
                                value: anilistManga.popularity?.toString() ?? 'N/A',
                                label: 'Popularity'
                            }),
                            App.createDUILabel({
                                id: 'mangaRating',
                                value: anilistManga.averageScore?.toString() ?? 'N/A',
                                label: 'Rating'
                            }),
                            App.createDUILabel({
                                id: 'mangaStatus',
                                value: this.formatStatus(anilistManga.status),
                                label: 'Status'
                            }),
                            ...(entry?.updatedAt ? [App.createDUILabel({
                                id: 'aniListUpdatedAt',
                                label: 'Updated on AniList',
                                value: new Date(entry.updatedAt * 1000).toLocaleString(),
                            })] : []),
                            App.createDUILabel({
                                id: 'mangaIsAdult',
                                value: anilistManga.isAdult ? 'Yes' : 'No',
                                label: 'Is Adult'
                            })
                        ]
                    }),
                    // User interactive items
                    // Status
                    App.createDUISection({
                        id: 'trackStatus',
                        header: 'Manga Status',
                        footer: 'Warning: Setting this to NONE will delete the listing from Anilist',
                        isHidden: false,
                        rows: async () => [
                            App.createDUISelect({
                                id: 'status',
                                value: bind('status'),
                                allowsMultiselect: false,
                                label: 'Status',
                                labelResolver: async (value) => {
                                    return this.formatStatus(value)
                                },
                                options: [
                                    'NONE',
                                    'CURRENT',
                                    'PLANNING',
                                    'COMPLETED',
                                    'DROPPED',
                                    'PAUSED',
                                    'REPEATING'
                                ]
                            })
                        ]
                    }),
                    // Progress
                    App.createDUISection({
                        id: 'manage',
                        header: 'Progress on AniList',
                        footer: 'AniList stores chapter and volume totals for this title.',
                        isHidden: false,
                        rows: async () => [
                            App.createDUIStepper({
                                id: 'progress',
                                label: 'Chapter',
                                value: bind('progress'),
                                min: 0,
                                step: 1
                            }),
                            App.createDUIStepper({
                                id: 'progressVolumes',
                                label: 'Volume',
                                value: bind('progressVolumes'),
                                min: 0,
                                step: 1
                            }),
                            App.createDUIStepper({
                                id: 'repeat',
                                label: 'Times Re-Read',
                                value: bind('repeat'),
                                min: 0,
                                step: 1
                            }),
                        ]
                    }),
                    ...(customLists.length ? [App.createDUISection({
                        id: 'aniListCustomLists',
                        header: 'AniList Custom Lists',
                        isHidden: false,
                        rows: async () => [App.createDUISelect({
                            id: 'customLists',
                            label: 'Custom Lists',
                            allowsMultiselect: true,
                            options: customLists,
                            value: bind('customLists'),
                            labelResolver: async name => name,
                        })],
                    })] : []),
                    // Rating
                    App.createDUISection({
                        id: 'rateSection',
                        header: 'Rating',
                        footer: 'This uses your rating preference set on AniList',
                        isHidden: false,
                        rows: async () => [
                            App.createDUIStepper({
                                id: 'score',
                                label: 'Score',
                                value: bind('score'),
                                min: 0,
                                max: this.scoreFormatLimit(user.mediaListOptions?.scoreFormat ?? 'POINT_10'),
                                step: user.mediaListOptions?.scoreFormat?.includes('DECIMAL') === true ? 0.1 : 1
                            })
                        ]
                    }),
                    // privacy
                    App.createDUISection({
                        id: 'privacy_settings',
                        header: 'Privacy Settings',
                        isHidden: false,
                        rows: async () => [
                            App.createDUISwitch({
                                id: 'private',
                                label: 'Private',
                                value: bind('private'),
                            }),
                            App.createDUISwitch({
                                id: 'hiddenFromStatusLists',
                                label: 'Hide From Status List',
                                value: bind('hiddenFromStatusLists'),
                            })
                        ]
                    }),
                    // Notes
                    App.createDUISection({
                        id: 'mangaNotes',
                        header: 'Notes',
                        isHidden: false,
                        rows: async () => [
                            App.createDUIInputField({
                                id: 'notes',
                                label: 'Notes',
                                value: bind('notes'),
                            })
                        ]
                    })
                ]
            },
            onSubmit: async (values) => {
                if (!initial || !draft) return
                const submitted = Object.fromEntries(Object.keys(initial)
                    .filter(key => values[key] !== undefined)
                    .map(key => [key, values[key]])) as Partial<EntryFormValues>
                const { status: selectedStatus, ...fields } = { ...draft, ...submitted }
                const status = selectedStatus[0]
                if (!status) return
                if (status === 'NONE') {
                    if (entryId != null && status !== initial.status[0]) {
                        const result = await this.query<{ DeleteMediaListEntry?: { deleted?: boolean } }>(deleteMangaProgressMutation(entryId))
                        if (!result.DeleteMediaListEntry?.deleted) throw new Error('AniList did not delete the entry')
                        entryId = undefined
                    } else if (entryId == null && fields.customLists.length) {
                        throw new Error('Select an AniList status before saving custom lists')
                    }
                    return
                }

                const selectedLists = new Set(fields.customLists)
                const selected = { ...fields, customLists: customLists.filter(name => selectedLists.has(name)) }
                const changes = Object.fromEntries(Object.entries(selected).filter(([key, value]) =>
                    JSON.stringify(value) !== JSON.stringify(initial?.[key as keyof EntryFormValues])
                ))
                const statusChanged = status !== initial.status[0]
                if (entryId != null && !statusChanged && !Object.keys(changes).length) return
                entryId = await this.saveProgress({
                    ...(entryId == null ? selected : changes),
                    id: entryId,
                    mediaId: Number(mangaId),
                    status: entryId == null || statusChanged ? status : undefined,
                })
                initial = { ...selected, status: [status] }
                draft = { ...initial, status: [status], customLists: [...initial.customLists] }
            }
        })
    }

    async getMangaDetails(mangaId: string): Promise<SourceManga> {
        const { Media: anilistManga } = await this.query<AnilistManga.Result>(getMangaQuery(Number(mangaId)))
        if (anilistManga == null) {
            return Promise.reject()
        }

        return App.createSourceManga({
            id: mangaId,
            mangaInfo: App.createMangaInfo({
                image: anilistManga.coverImage?.extraLarge ?? '',
                titles: [
                    anilistManga.title?.romaji,
                    anilistManga.title?.english,
                    anilistManga.title?.native
                ].filter(x => x != null) as string[],
                artist: anilistManga.staff?.edges?.find(x => x?.role?.toLowerCase() == 'art')?.node?.name?.full ?? 'Unknown',
                author: anilistManga.staff?.edges?.find(x => x?.role?.toLowerCase() == 'story')?.node?.name?.full ?? 'Unknown',
                desc: anilistManga?.description || '',
                hentai: anilistManga.isAdult,
                rating: anilistManga.averageScore,
                // eslint-disable-next-line @typescript-eslint/ban-ts-comment
                // @ts-ignore
                status: anilistManga.status,
                banner: anilistManga.bannerImage
            })
        })
    }

    async getSourceMenu(): Promise<DUISection> {
        return App.createDUISection({
            id: 'sourceMenu',
            header: 'Source Menu',
            isHidden: false,
            rows: async () => {
                const isLoggedIn = await this.userInfo.isLoggedIn()
                if (isLoggedIn) {
                    return [
                        trackerSettings(this.stateManager),
                        App.createDUILabel({
                            id: 'userInfo',
                            label: 'Logged-in as',
                            value: (await this.userInfo.get())?.name ?? 'ERROR'
                        }),
                        App.createDUIButton({
                            id: 'logout',
                            label: 'Logout',
                            onTap: async () => {
                                await this.accessToken.set(undefined)
                            }
                        })
                    ]
                } else {
                    return [
                        trackerSettings(this.stateManager),
                        App.createDUIOAuthButton({
                            id: 'anilistLogin',
                            authorizeEndpoint: 'https://anilist.co/api/v2/oauth/authorize',
                            clientId: '5459',
                            label: 'Login with Anilist',
                            responseType: {
                                type: 'token'
                            },
                            successHandler: async (token) => {
                                await this.accessToken.set(token)
                            }
                        })
                    ]
                }
            }
        })
    }

    async processChapterReadActionQueue(actionQueue: TrackerActionQueue): Promise<void> {
        const chapterReadActions = await actionQueue.queuedChapterReadActions()
        if (!(await this.accessToken.isValid())) {
            for (const action of chapterReadActions) await actionQueue.retryChapterReadAction(action)
            return
        }
        const progressByMedia = new Map<number, { progress: number; progressVolumes: number }>()

        for (const readAction of chapterReadActions) {
            const mediaId = Number(readAction.mangaId)
            try {
                if (!Number.isInteger(mediaId) || mediaId <= 0) throw new Error('Invalid AniList media ID')
                let current = progressByMedia.get(mediaId)
                if (!current) {
                    const { Media } = await this.query<AnilistManga.Result>(getMangaProgressQuery(mediaId), 0)
                    if (Media?.id !== mediaId) throw new Error('AniList did not return the linked manga')
                    current = {
                        progress: Media.mediaListEntry?.progress ?? 0,
                        progressVolumes: Media.mediaListEntry?.progressVolumes ?? 0,
                    }
                    progressByMedia.set(mediaId, current)
                }

                const chapter = Math.floor(readAction.chapterNumber)
                const volume = Math.floor(readAction.volumeNumber)
                const progress = Number.isFinite(chapter) && chapter > current.progress ? chapter : undefined
                const progressVolumes = Number.isFinite(volume) && volume > current.progressVolumes ? volume : undefined
                if (progress !== undefined || progressVolumes !== undefined) {
                    await this.saveProgress({ mediaId, progress, progressVolumes }, 0)
                    progressByMedia.set(mediaId, {
                        progress: progress ?? current.progress,
                        progressVolumes: progressVolumes ?? current.progressVolumes,
                    })
                }
                await actionQueue.discardChapterReadAction(readAction)
            } catch {
                progressByMedia.delete(mediaId)
                await actionQueue.retryChapterReadAction(readAction)
            }
        }
    }

    // Utility
    scoreFormatLimit(format: AnilistUser.ScoreFormat): number | undefined {
        const extracted = /\d+/gi.exec(format)?.[0]
        return extracted != null ? Number(extracted) : undefined
    }

    formatStatus(value: string | undefined): string {
        switch (value) {
            case 'CURRENT': return 'Reading'
            case 'PLANNING': return 'Planned'
            case 'COMPLETED': return 'Completed'
            case 'DROPPED': return 'Dropped'
            case 'PAUSED': return 'On-Hold'
            case 'REPEATING': return 'Re-Reading'

            case 'FINISHED': return 'Finished'
            case 'RELEASING': return 'Releasing'
            case 'NOT_YET_RELEASED': return 'Not Yet Released'
            case 'CANCELLED': return 'Cancelled'
            case 'HIATUS': return 'Hiatus'

            case 'NONE': return 'None'
            default: return 'N/A'
        }
    }
}
