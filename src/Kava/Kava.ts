import {
	BadgeColor,
	Chapter,
	ChapterDetails,
	ChapterProviding,
	ContentRating,
	DUIForm,
	DUISection,
	HomePageSectionsProviding,
	HomeSection,
	MangaProgress,
	MangaProgressProviding,
	MangaProviding,
	PagedResults,
	PartialSourceManga,
	RequestManagerProviding,
	SearchRequest,
	SearchResultsProviding,
	SourceInfo,
	SourceIntents,
	SourceManga,
	Tag,
	TagSection,
	TrackerActionQueue
} from '@paperback/types';
import {
	serverSettingsMenu
} from './Settings';
import {
	KavitaRequestInterceptor,
	getKavitaAPI,
	getOptions,
	getSeriesDetails,
	getServerUnavailableMangaTiles,
	reqeustToString
} from './Common';
import { searchRequest } from './Search';
import { CacheManager } from './CacheManager';

const SERIES_FILTER_ENTITY_TYPE = 0;

interface SeriesSmartFilter {
	id: number;
	name: string;
	filter: string;
	entityType?: number;
}

function isSeriesFilter(filter: { entityType?: number }): boolean {
	return (filter.entityType ?? SERIES_FILTER_ENTITY_TYPE) === SERIES_FILTER_ENTITY_TYPE;
}

const sortHelper = (a: any, b: any) => {
	if (a.volume === b.volume) {
		if (typeof a._sortOrder === 'number' && typeof b._sortOrder === 'number' && a._sortOrder !== b._sortOrder) {
			return a._sortOrder - b._sortOrder;
		}
		return a.chapNum === b.chapNum ? a._index - b._index : a.chapNum - b.chapNum;
	}
	return a.volume === 0 || b.volume === 0 ? b.volume - a.volume : a.volume - b.volume;
}

export const KavaInfo: SourceInfo = {
	version: '1.4.1',
	name: 'Kava',
	icon: 'icon.png',
	author: 'browniis',
	authorWebsite: 'https://github.com/browniis/paperbacktools',
	description: 'Kavita 0.9+ client extension for Paperback (fork of Kavya)',
	contentRating: ContentRating.EVERYONE,
	websiteBaseURL: 'https://www.kavitareader.com/',
	sourceTags: [
		{
			text: 'Kavita',
			type: BadgeColor.GREEN,
		},
	],
	intents: SourceIntents.COLLECTION_MANAGEMENT | SourceIntents.HOMEPAGE_SECTIONS | SourceIntents.MANGA_CHAPTERS | SourceIntents.MANGA_TRACKING | SourceIntents.SETTINGS_UI
};

export class Kava implements ChapterProviding, HomePageSectionsProviding, MangaProgressProviding, MangaProviding, RequestManagerProviding, SearchResultsProviding {
	stateManager = App.createSourceStateManager();

	cacheManager = new CacheManager();
	interceptor = new KavitaRequestInterceptor(this.stateManager);
	
	requestManager = App.createRequestManager({
		requestsPerSecond: 8,
		requestTimeout: 20000,
		interceptor: this.interceptor
	});

	async getSourceMenu(): Promise<DUISection> {
		return App.createDUISection({
			id: 'main',
			header: 'Source Settings',
			isHidden: false,
			rows: async () => [
				serverSettingsMenu(this.stateManager, this.interceptor)
			],
		});
	}

	async getMangaDetails(mangaId: string): Promise<SourceManga> {
		return App.createSourceManga({
			id: mangaId,
			mangaInfo: App.createMangaInfo({
				...(await getSeriesDetails(mangaId, this.requestManager, this.stateManager))
			})
		});
	}

	async getChapters(mangaId: string): Promise<Chapter[]> {
		const kavitaAPI = await getKavitaAPI(this.stateManager);

		const request = App.createRequest({
			url: `${kavitaAPI.url}/Series/volumes`,
			param: `?seriesId=${mangaId}`,
			method: 'GET',
		});

		const response = await this.requestManager.schedule(request, 1);
		const result = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;

		const chapters: any[] = [], specials: any[] = [];

		let i = 0;
		let j = 1;
		for (const volume of result) {
			for (const chapter of (volume.chapters ?? [])) {
				const range: string = chapter.range ?? '';
				const titleName: string = chapter.titleName ?? '';
				const name = chapter.number === range ? titleName : `${range.replace(`${chapter.number}-`, '')}${titleName ? ` - ${titleName}` : ''}`;
				const title: string = range.endsWith('.epub') ? range.slice(0, -5) : (range.includes('.') ? range.slice(0, range.lastIndexOf('.')) : range);
				const progress: string = chapter.pagesRead === 0 ? '' : chapter.pages === chapter.pagesRead ? '· Read' : `· Reading ${chapter.pagesRead} page`;
				const parsedChapNum = parseFloat(chapter.number);
				const parsedVolNum = parseFloat(volume.name);
				const volNum = (chapter.isSpecial || volume.number === -100000 || volume.name === '-100000' || isNaN(parsedVolNum)) ? 0 : parsedVolNum;
				
				const item: any = {
					id: `${chapter.id}`,
					mangaId: mangaId,
					chapNum: chapter.number === '-100000' ? 1 : (chapter.isSpecial ? j++ : (isNaN(parsedChapNum) ? 0 : parsedChapNum)), // chapter.number is 0 when it's a special
					name: chapter.isSpecial ? title : name,
					time: new Date(chapter.releaseDate === '0001-01-01T00:00:00' ? chapter.created : chapter.releaseDate),
					volume: volNum, // assign both special and chapters w/o volumes w/ volume 0 as it's hidden by paperback
					group: `${(chapter.isSpecial ? 'Specials · ' : '')}${chapter.pages} pages ${progress}`,
					_sortOrder: typeof chapter.sortOrder === 'number' ? chapter.sortOrder : undefined,
					_index: i++,
					// sortIndex is unused, as it seems to have an issue when changing the sort order
				};
				
				if (chapter.isSpecial) specials.push(item);
				else chapters.push(item);
			}
		}

		chapters.sort(sortHelper);
		return chapters.concat(specials).map((item, index) => {
			return App.createChapter({
				...item,
				sortingIndex: index
			});
		});
	}

	async getChapterDetails(
		mangaId: string,
		chapterId: string
	): Promise<ChapterDetails> {
		const kavitaAPI = await getKavitaAPI(this.stateManager);

		const request = App.createRequest({
			url: `${kavitaAPI.url}/Series/chapter`,
			param: `?chapterId=${chapterId}`,
			method: 'GET',
		});

		const response = await this.requestManager.schedule(request, 1);
		const result = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;

		const pages: string[] = [];
		for (let i = 0;i < result.pages;i++) {
			pages.push(`FAKE*/${i}?*REAL*${kavitaAPI.url}/Reader/image?chapterId=${chapterId}&page=${i}&apiKey=${kavitaAPI.key}&extractPdf=true`);
		}

		return App.createChapterDetails({
			id: chapterId,
			mangaId: mangaId,
			pages: pages
		});
	}

	async getSearchResults(
		searchQuery: SearchRequest,
		metadata: any
	): Promise<PagedResults> {
		return await searchRequest(searchQuery, metadata, this.requestManager, this.interceptor, this.stateManager, this.cacheManager);
	}

	async getSearchTags(): Promise<TagSection[]> {
		// This function is also called when the user search in an other source. It should not throw if the server is unavailable.
		if (!(await this.interceptor.isServerAvailable())) {
			return [];
		}

		const kavitaAPI = await getKavitaAPI(this.stateManager);
		const { excludeUnsupportedLibrary } = await getOptions(this.stateManager);

		const includeLibraryIds: string[] = [];

		const libraryRequest = App.createRequest({
			url: `${kavitaAPI.url}/Library/libraries`,
			method: 'GET',
		});

		const libraryResponse = await this.requestManager.schedule(libraryRequest, 1);
		const libraryResult = JSON.parse(libraryResponse.data ?? '[]');

		for (const library of libraryResult) {
			if (excludeUnsupportedLibrary && (library.type === 2 || library.type === 4)) continue;
			includeLibraryIds.push(library.id);
		}
		
		const tagNames: string[] = ['genres', 'people', 'tags'];
		const tagSections: any = [];

		const promises: Promise<void>[] = [];

		for (const tagName of tagNames) {
			const request = App.createRequest({
				url: `${kavitaAPI.url}/Metadata/${tagName}`,
				param: `?libraryIds=${includeLibraryIds.join(',')}`,
				method: 'GET',
			});

			promises.push(
				this.requestManager.schedule(request, 1).then((response) => {
					const result = JSON.parse(response.data ?? '[]');

					const names: string[] = [];
					const tags: Tag[] = [];

					result.forEach(async (item: any) => {
						switch (tagName) {
							case 'people':
								if (!names.includes(item.name)) {
									names.push(item.name);
									const role = item.role ?? item.roles?.[0] ?? 0;
									tags.push(App.createTag({id: `${tagName}-${role}.${item.id}`, label: item.name}))
								}
								break;
							default:
								tags.push(App.createTag({id: `${tagName}-${item.id}`, label: item.title}))
						}
					});

					tagSections[tagName] = App.createTagSection({
						id: tagName,
						label: tagName,
						tags: tags
					});
				})
			);
		}

		// Include Kavita Collections as a searchable tag section
		promises.push(
			this.requestManager.schedule(App.createRequest({
				url: `${kavitaAPI.url}/Collection`,
				param: '?ownedOnly=false',
				method: 'GET',
			}), 1).then((response) => {
				const collections = JSON.parse(response.data ?? '[]');
				const tags: Tag[] = [];
				for (const col of (Array.isArray(collections) ? collections : [])) {
					tags.push(App.createTag({ id: `collections-${col.id}`, label: col.title }));
				}
				if (tags.length > 0) {
					tagSections['collections'] = App.createTagSection({
						id: 'collections',
						label: 'collections',
						tags: tags
					});
				}
			}).catch(() => { /* ignore if collections unavailable */ })
		);

		await Promise.all(promises);
		const orderedSections = tagNames.map((tag) => tagSections[tag]).filter(Boolean);
		if (tagSections['collections']) orderedSections.push(tagSections['collections']);
		return orderedSections;
	}

	private async getSeriesSmartFilters(apiUrl: string): Promise<SeriesSmartFilter[]> {
		const response = await this.requestManager.schedule(App.createRequest({
			url: `${apiUrl}/Filter`,
			method: 'GET',
		}), 1);
		if (response.status !== 200) throw new Error(`Could not load Kavita Smart Filters (HTTP ${response.status})`);

		const filters = JSON.parse(response.data ?? '[]');
		return Array.isArray(filters) ? filters.filter((filter: SeriesSmartFilter) =>
			filter && isSeriesFilter(filter) && typeof filter.filter === 'string' && filter.filter.trim().length > 0
		) : [];
	}

	private async decodeSeriesSmartFilter(apiUrl: string, encodedFilter: string | undefined): Promise<Record<string, unknown>> {
		if (!encodedFilter) throw new Error('Kavita Smart Filter has no saved criteria');
		const response = await this.requestManager.schedule(App.createRequest({
			url: `${apiUrl}/Filter/decode`,
			data: JSON.stringify({ encodedFilter }),
			method: 'POST',
		}), 1);
		if (response.status !== 200) throw new Error(`Could not decode Kavita Smart Filter (HTTP ${response.status})`);

		const filter = JSON.parse(response.data ?? 'null');
		if (!filter || !isSeriesFilter(filter) || typeof filter.combination !== 'number') {
			throw new Error('Kavita returned an invalid series filter');
		}
		return filter;
	}

	async getHomePageSections(
		sectionCallback: (section: HomeSection) => void
	): Promise<void> {
		// This function is called on the homepage and should not throw if the server is unavailable
		if (!(await this.interceptor.isServerAvailable())) {
			sectionCallback(
				App.createHomeSection({ 
					id: 'placeholder-id',
					title: 'Library',
					items: getServerUnavailableMangaTiles(),
					containsMoreItems: false,
					type: 'singleRowNormal'
				})
			);
			return;
		}

		// We won't use `await this.getKavitaAPI()` as we do not want to throw an error on
		// the homepage when server settings are not set
		const kavitaAPI = await getKavitaAPI(this.stateManager);
		const { showOnDeck, showRecentlyUpdated, showNewlyAdded, showWantToRead, showCollections, showSmartFilters, excludeUnsupportedLibrary } = await getOptions(this.stateManager);
		const pageSize = (await getOptions(this.stateManager)).pageSize / 2;

		// Build configured homepage sections
		const sections: HomeSection[] = [];
		const smartFilterEncoded: Record<string, string> = {};

		if (showOnDeck) {
			sections.push(App.createHomeSection({
				id: 'ondeck',
				title: 'On Deck',
				containsMoreItems: false,
				type: 'singleRowNormal'
			}));
		}

		if (showWantToRead) {
			sections.push(App.createHomeSection({
				id: 'wanttoread',
				title: 'Want to Read',
				containsMoreItems: false,
				type: 'singleRowNormal'
			}));
		}

		if (showRecentlyUpdated) {
			sections.push(App.createHomeSection({
				id: 'recentlyupdated',
				title: 'Recently Updated Series',
				containsMoreItems: false,
				type: 'singleRowNormal'
			}));
		}

		if (showNewlyAdded) {
			sections.push(App.createHomeSection({
				id: 'newlyadded',
				title: 'Newly Added Series',
				containsMoreItems: false,
				type: 'singleRowNormal'
			}));
		}

		if (showCollections) {
			try {
				const colResp = await this.requestManager.schedule(App.createRequest({
					url: `${kavitaAPI.url}/Collection`,
					param: '?ownedOnly=false',
					method: 'GET',
				}), 1);
				const collections = JSON.parse(colResp.data ?? '[]');
				for (const col of (Array.isArray(collections) ? collections : [])) {
					sections.push(App.createHomeSection({
						id: `collection-${col.id}`,
						title: col.title,
						containsMoreItems: false,
						type: 'singleRowNormal'
					}));
				}
			} catch { /* ignore */ }
		}

		if (showSmartFilters) {
			try {
				for (const f of await this.getSeriesSmartFilters(kavitaAPI.url)) {
					const sid = `filter-${f.id}`;
					smartFilterEncoded[sid] = f.filter;
					sections.push(App.createHomeSection({
						id: sid,
						title: f.name,
						containsMoreItems: false,
						type: 'singleRowNormal'
					}));
				}
			} catch { /* ignore */ }
		}

		const request = App.createRequest({
			url: `${kavitaAPI.url}/Library/libraries`,
			method: 'GET',
		});

		const response = await this.requestManager.schedule(request, 1);
		const result = JSON.parse(response.data ?? '[]');

		const excludeLibraryIds: number[] = [];
		
		for (const library of result) {
			if (excludeUnsupportedLibrary && (library.type === 2 || library.type === 4)) {
				excludeLibraryIds.push(library.id);
				continue;
			}

			sections.push(App.createHomeSection({
				id: `${library.id}`,
				title: library.name,
				containsMoreItems: false,
				type: 'singleRowNormal'
			}));
		}

		const promises: Promise<void>[] = [];

		for (const section of sections) {
			sectionCallback(section);
		}

		for (const section of sections) {
			let apiPath: string, body: any = {}, id: string = 'id', title: string = 'name';
			if (section.id === 'ondeck') {
				apiPath = `${kavitaAPI.url}/Series/on-deck?PageNumber=1&PageSize=${pageSize}`;
			} else if (section.id === 'wanttoread') {
				apiPath = `${kavitaAPI.url}/want-to-read/v2?PageNumber=1&PageSize=${pageSize}`;
			} else if (section.id === 'recentlyupdated') {
				apiPath = `${kavitaAPI.url}/Series/recently-updated-series`;
				id = 'seriesId', title = 'seriesName';
			} else if (section.id === 'newlyadded') {
				apiPath = `${kavitaAPI.url}/Series/recently-added-v2?PageNumber=1&PageSize=${pageSize}`;
			} else if (section.id.startsWith('collection-')) {
				const colId = section.id.slice('collection-'.length);
				apiPath = `${kavitaAPI.url}/Series/all-v2?PageNumber=1&PageSize=${pageSize}`;
				body = {
					statements: [{ comparison: 5, field: 7, value: colId }],
					combination: 1,
					sortOptions: { sortField: 1, isAscending: true },
					limitTo: 0
				};
			} else if (section.id.startsWith('filter-')) {
				apiPath = `${kavitaAPI.url}/Series/all-v2?PageNumber=1&PageSize=${pageSize}`;
				try {
					body = await this.decodeSeriesSmartFilter(kavitaAPI.url, smartFilterEncoded[section.id]);
				} catch {
					section.items = [];
					sectionCallback(section);
					continue;
				}
			} else {
				apiPath = `${kavitaAPI.url}/Series/v2?PageNumber=1&PageSize=${pageSize}`;
				body = {
					statements: [{ comparison: 0, field: 19, value: section.id }],
					combination: 1,
					sortOptions: { sortField: 1, isAscending: true },
					limitTo: 0
				};
			}
			
			const request = App.createRequest({
				url: apiPath,
				data: JSON.stringify(body),
				method: 'POST',
			});

			// Get the section data
			promises.push(
				this.requestManager.schedule(request, 1).then((response) => {
					const result = JSON.parse(response.data ?? '[]');
					this.cacheManager.setCachedData(reqeustToString(request), result);

					const tiles: PartialSourceManga[] = [];
					
					for (const series of result) {
						if (excludeUnsupportedLibrary && excludeLibraryIds.includes(series.libraryId)) continue;
						tiles.push(App.createPartialSourceManga({
							title: series[title],
							image: `${kavitaAPI.url}/image/series-cover?seriesId=${series[id]}&apiKey=${kavitaAPI.key}`,
							mangaId: `${series[id]}`,
							subtitle: undefined
						}));
					}
					
					section.items = tiles;
					if (tiles.length === pageSize) section.containsMoreItems = true;
					sectionCallback(section);
				})
			);
		}

		// Make sure the function completes
		await Promise.all(promises);
	}

	async getViewMoreItems(
		homepageSectionId: string,
		metadata: any
	): Promise<PagedResults> {
		const kavitaAPI = await getKavitaAPI(this.stateManager);
		const { pageSize, excludeUnsupportedLibrary } = await getOptions(this.stateManager);
		const excludeLibraryIds: number[] = [];
		const page: number = (metadata?.page ?? 0) + 1;
		let smartFilter: Record<string, unknown> | undefined;

		let apiPath: string, body: any = {}, id: string = 'id', title: string = 'name', checkLibraryId = false, useBuiltInCache: boolean = false;
		if (homepageSectionId === 'ondeck') {
			apiPath = `${kavitaAPI.url}/Series/on-deck?PageNumber=${page}&PageSize=${pageSize}`;
			checkLibraryId = true;
		} else if (homepageSectionId === 'wanttoread') {
			apiPath = `${kavitaAPI.url}/want-to-read/v2?PageNumber=${page}&PageSize=${pageSize}`;
			checkLibraryId = true;
		} else if (homepageSectionId === 'recentlyupdated') {
			apiPath = `${kavitaAPI.url}/Series/recently-updated-series`;
			id = 'seriesId', title = 'seriesName';
			checkLibraryId = true;
			useBuiltInCache = true;
		} else if (homepageSectionId === 'newlyadded') {
			apiPath = `${kavitaAPI.url}/Series/recently-added-v2?PageNumber=${page}&PageSize=${pageSize}`;
			checkLibraryId = true;
		} else if (homepageSectionId.startsWith('collection-')) {
			const colId = homepageSectionId.slice('collection-'.length);
			apiPath = `${kavitaAPI.url}/Series/all-v2?PageNumber=${page}&PageSize=${pageSize}`;
			body = {
				statements: [{ comparison: 5, field: 7, value: colId }],
				combination: 1,
				sortOptions: { sortField: 1, isAscending: true },
				limitTo: 0
			};
			checkLibraryId = true;
		} else if (homepageSectionId.startsWith('filter-')) {
			smartFilter = metadata?.smartFilter;
			if (!smartFilter) {
				const filters = await this.getSeriesSmartFilters(kavitaAPI.url);
				const filter = filters.find(({ id }) => `filter-${id}` === homepageSectionId);
				if (!filter) return App.createPagedResults({ results: [] });
				smartFilter = await this.decodeSeriesSmartFilter(kavitaAPI.url, filter.filter);
			}
			apiPath = `${kavitaAPI.url}/Series/all-v2?PageNumber=${page}&PageSize=${pageSize}`;
			body = smartFilter;
			checkLibraryId = true;
		} else {
			apiPath = `${kavitaAPI.url}/Series/v2?PageNumber=${page}&PageSize=${pageSize}`;
			body = {
				statements: [{ comparison: 0, field: 19, value: homepageSectionId }],
				combination: 1,
				sortOptions: { sortField: 1, isAscending: true },
				limitTo: 0
			};
		}

		const request = App.createRequest({
			url: apiPath,
			data: JSON.stringify(body),
			method: 'POST'
		});

		let result: any;
		if (useBuiltInCache) {
			result = this.cacheManager.getCachedData(reqeustToString(request));
		}

		if (result === undefined) {
			const response = await this.requestManager.schedule(request, 1);
			result = JSON.parse(response.data ?? '[]');
		}

		if (useBuiltInCache) {
			this.cacheManager.setCachedData(reqeustToString(request), result);
			result = result.slice((page - 1) * pageSize, page * pageSize);
		}

		if (checkLibraryId) {
			const libraryRequest = App.createRequest({
				url: `${kavitaAPI.url}/Library/libraries`,
				method: 'GET',
			});

			const libraryResponse = await this.requestManager.schedule(libraryRequest, 1);
			const libraryResult = JSON.parse(libraryResponse.data ?? '[]');

			for (const library of libraryResult) {
				if (library.type === 2 || library.type === 4) excludeLibraryIds.push(library.id);
			}
		}

		const tiles: PartialSourceManga[] = [];
		for (const series of result) {
			if (checkLibraryId && excludeUnsupportedLibrary && excludeLibraryIds.includes(series.libraryId)) continue;
			tiles.push(App.createPartialSourceManga({
				title: series[title],
				image: `${kavitaAPI.url}/image/series-cover?seriesId=${series[id]}&apiKey=${kavitaAPI.key}`,
				mangaId: `${series[id]}`,
				subtitle: undefined
			}));
		}

		metadata = tiles.length === 0 ? undefined : smartFilter ? { page, smartFilter } : { page };
		return App.createPagedResults({
			results: tiles,
			metadata: metadata
		});
	}

	async getMangaProgress(mangaId: string): Promise<MangaProgress | undefined> {
		const kavitaAPI = await getKavitaAPI(this.stateManager);
		const request = App.createRequest({
			url: `${kavitaAPI.url}/Series/volumes`,
			param: `?seriesId=${mangaId}`,
			method: 'GET',
		});

		const response = await this.requestManager.schedule(request, 1);
		const result = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;

		const chapters: any[] = [];

		let i = 0;
		for (const volume of result) {
			for (const chapter of (volume.chapters ?? [])) {
				const parsedChapNum = parseFloat(chapter.number);
				const item: any = {
					chapNum: isNaN(parsedChapNum) ? 0 : parsedChapNum,
					volume: volume.number === -100000 ? 0 : volume.number,
					time: new Date(chapter.lastReadingProgressUtc),
					read: chapter.pagesRead === chapter.pages,
					_index: i++,
				};
				
				if (!chapter.isSpecial) chapters.push(item);
			}
		}

		chapters.sort(sortHelper);

		let lastReadChapterNumber = 0;
		let lastReadVolumeNumber = 0;
		let lastReadTime = new Date(0);

		for (const chapter of chapters) {
			if (chapter.read) {
				lastReadChapterNumber = chapter.chapNum;
				lastReadVolumeNumber = chapter.volume;
				lastReadTime = chapter.time;
			} else {
				break;
			}
		}
		
		return App.createMangaProgress({
			mangaId: mangaId,
			lastReadChapterNumber: lastReadChapterNumber,
			lastReadVolumeNumber: lastReadVolumeNumber,
			trackedListName: 'Kavita',
			lastReadTime: lastReadTime
		});
	}

	async getMangaProgressManagementForm(mangaId: string): Promise<DUIForm> {
		let initialWantToRead = false;
		return App.createDUIForm({
			sections: async () => {
				const kavitaAPI = await getKavitaAPI(this.stateManager);

				const [seriesResponse, wtrResponse] = await Promise.all([
					this.requestManager.schedule(App.createRequest({
						url: `${kavitaAPI.url}/Series/${mangaId}`,
						method: 'GET',
					}), 1),
					this.requestManager.schedule(App.createRequest({
						url: `${kavitaAPI.url}/want-to-read`,
						param: `?seriesId=${mangaId}`,
						method: 'GET',
					}), 1).catch(() => undefined)
				]);
				const result = JSON.parse(seriesResponse?.data ?? '{}');
				initialWantToRead = (wtrResponse?.data ?? '').trim() === 'true';

				return [
					App.createDUISection({
						id: 'seriesInfo',
						header: 'Info',
						isHidden: false,
						rows: async () => [
							App.createDUILabel({
								id: 'seriesId',
								label: 'SeriesID',
								value: mangaId
							}),
							App.createDUILabel({
								id: 'libraryId',
								label: 'LibraryID',
								value: `${result.libraryId}`
							}),
							App.createDUILabel({
								id: 'pagesRead',
								label: 'Pages Read',
								value: `${result.pagesRead} / ${result.pages}`
							}),
							App.createDUISwitch({
								id: 'wantToRead',
								label: 'Want to Read',
								value: initialWantToRead
							})
						]
					}),
					App.createDUISection({
						id: 'userReview',
						header: 'Rating & Review',
						isHidden: false,
						rows: async () => [
							App.createDUIStepper({
								id: 'rating',
								label: 'Rating',
								value: result.userRating ?? 0,
								min: 0,
								max: 5,
								step: 1
							}),
							App.createDUIInputField({
								id: 'review',
								label: '',
								value: result.userReview ?? '',
							})
						]
					})
				]
			},
			onSubmit: async (values) => {
				const kavitaAPI = await getKavitaAPI(this.stateManager);
				const numericId = parseInt(mangaId);

				await this.requestManager.schedule(App.createRequest({
					url: `${kavitaAPI.url}/Series/update-rating`,
					data: JSON.stringify({ seriesId: numericId, userRating: values.rating, userReview: values.review }),
					method: 'POST'
				}), 1);

				if (typeof values.review === 'string' && values.review.trim().length > 0) {
					await this.requestManager.schedule(App.createRequest({
						url: `${kavitaAPI.url}/review/series`,
						data: JSON.stringify({ seriesId: numericId, body: values.review }),
						method: 'POST'
					}), 1).catch(() => { /* ignore if review endpoint rejects */ });
				}

				if (typeof values.wantToRead === 'boolean' && values.wantToRead !== initialWantToRead) {
					const wtrPath = values.wantToRead ? 'want-to-read/add-series' : 'want-to-read/remove-series';
					await this.requestManager.schedule(App.createRequest({
						url: `${kavitaAPI.url}/${wtrPath}`,
						data: JSON.stringify({ seriesIds: [numericId] }),
						method: 'POST'
					}), 1);
				}
			}
		});
	}

	async processChapterReadActionQueue(actionQueue: TrackerActionQueue): Promise<void> {
		const chapterReadActions = await actionQueue.queuedChapterReadActions();
		const kavitaAPI = await getKavitaAPI(this.stateManager);

		for (const readAction of chapterReadActions) {
			if (!(await this.interceptor.isServerAvailable())) {
				await actionQueue.retryChapterReadAction(readAction);
				continue;
			}

			try {
				const chapterRequest = App.createRequest({
					url: `${kavitaAPI.url}/Reader/chapter-info`,
					param: `?chapterId=${readAction.sourceChapterId}`,
					method: 'GET',
				});

				const chapterResponse = await this.requestManager.schedule(chapterRequest, 1);
				const chapterResult = JSON.parse(chapterResponse?.data ?? '{}');

				const progressRequest = App.createRequest({
					url: `${kavitaAPI.url}/Reader/progress`,
					data: JSON.stringify({
						volumeId: chapterResult.volumeId,
						chapterId: parseInt(readAction.sourceChapterId),
						pageNum: chapterResult.pages,
						seriesId: chapterResult.seriesId,
						libraryId: chapterResult.libraryId
					}),
					method: 'POST',
				});

				const progressResponse = await this.requestManager.schedule(progressRequest, 1);

				if(progressResponse.status < 400) {
					await actionQueue.discardChapterReadAction(readAction);
				} else {
					await actionQueue.retryChapterReadAction(readAction);
				}
			} catch(error) {
				await actionQueue.retryChapterReadAction(readAction);
			}
		}
	}
}
