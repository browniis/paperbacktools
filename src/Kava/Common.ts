import {
	Request,
	RequestManager,
	Response,
	SearchRequest,
	SourceInterceptor,
	SourceStateManager,
	Tag,
	TagSection
} from '@paperback/types';

const KAVITA_PUBLICATION_STATUS: any = {
	0: 'Ongoing',
	1: 'Hiatus',
	2: 'Completed',
	3: 'Cancelled',
	4: 'Ended',
}

//
// Kavya Common Class & Methods
//
export class KavitaRequestInterceptor implements SourceInterceptor {
	stateManager: SourceStateManager;
	authorization: string;

	constructor(stateManager: SourceStateManager) {
		this.stateManager = stateManager;
		this.authorization = '';
	}

	async isServerAvailable(): Promise<boolean> {
		await this.getAuthorizationString();
		return this.authorization.startsWith('Bearer ');
	}

	async getAuthorizationString(): Promise<string> {
		if (this.authorization === '') {
			this.authorization = await getAuthorization(this.stateManager);
		}

		return this.authorization;
	}

	clearAuthorizationString(): void {
		this.authorization = '';
	}

	async interceptResponse(response: Response): Promise<Response> {
		if (response.status === 401) {
			this.clearAuthorizationString();
		}
		return response;
	}

	async interceptRequest(request: Request): Promise<Request> {

		request.headers = {
			...request.headers,
			...(typeof request.data === 'string' ? { 'Content-Type': 'application/json' } : {}),

			'Authorization': await this.getAuthorizationString()
		}

		if (request.url.startsWith('FAKE*')) {
			request.url = request.url.split('*REAL*').pop() ?? '';
		}

		return request;
	}
}

export function getServerUnavailableMangaTiles() {
	// This tile is used as a placeholder when the server is unavailable
	return [
		App.createPartialSourceManga({
			title: 'Server',
			image: '',
			mangaId: 'placeholder-id',
			subtitle: 'unavailable',
		}),
	];
}

export async function getExcludedLibraryIds(apiUrl: string, requestManager: RequestManager): Promise<number[]> {
	const response = await requestManager.schedule(App.createRequest({
		url: `${apiUrl}/Library/libraries`,
		method: 'GET',
	}), 1);
	const libraries: { id: number; type: number }[] = JSON.parse(response.data ?? '[]');
	return libraries.filter(library => library.type === 2 || library.type === 4).map(library => library.id);
}

const RELATION_LABELS: Record<string, string> = {
	prequels: 'Prequels',
	sequels: 'Sequels',
	spinOffs: 'Spin-offs',
	sideStories: 'Side Stories',
	parent: 'Parent Series',
	adaptations: 'Adaptations',
	alternativeSettings: 'Alternative Settings',
	alternativeVersions: 'Alternative Versions',
	editions: 'Editions',
	annuals: 'Annuals',
	contains: 'Contains',
	doujinshis: 'Doujinshi',
	characters: 'Shared Characters',
	cameos: 'Cameos',
	others: 'Other Related Series',
};

async function getRelatedSeriesTags(apiUrl: string, mangaId: string, requestManager: RequestManager, stateManager: SourceStateManager): Promise<TagSection[]> {
	const response = await requestManager.schedule(App.createRequest({
		url: `${apiUrl}/Series/all-related`,
		param: `?seriesId=${mangaId}`,
		method: 'GET',
	}), 1);
	if (response.status !== 200) return [];

	const related = JSON.parse(response.data ?? 'null');
	const { excludeUnsupportedLibrary } = await getOptions(stateManager);
	const excluded = excludeUnsupportedLibrary ? await getExcludedLibraryIds(apiUrl, requestManager) : [];
	const sections: TagSection[] = [];
	for (const [relation, label] of Object.entries(RELATION_LABELS)) {
		const titles: { id: number; name: string; libraryId: number }[] = related?.[relation];
		if (!Array.isArray(titles)) continue;

		const tags = titles.filter(series =>
			Number.isInteger(series?.id) && series.id > 0 && String(series.id) !== mangaId &&
			typeof series.name === 'string' && series.name.length > 0 && !excluded.includes(series.libraryId)
		).map(series => App.createTag({ id: `related-series-${series.id}`, label: series.name }));
		if (tags.length) sections.push(App.createTagSection({ id: `related-${relation}`, label, tags }));
	}
	return sections;
}

export async function getSeriesDetails(mangaId: string, requestManager: RequestManager, stateManager: SourceStateManager) {
	const kavitaAPI = await getKavitaAPI(stateManager);

	const seriesRequest = App.createRequest({
		url: `${kavitaAPI.url}/Series/${mangaId}`,
		method: 'GET',
	});
	const metadataRequest = App.createRequest({
		url: `${kavitaAPI.url}/Series/metadata`,
		param: `?seriesId=${mangaId}`,
		method: 'GET',
	});

	const [seriesResponse, metadataResponse, relatedTags] = await Promise.all([
		requestManager.schedule(seriesRequest, 1),
		requestManager.schedule(metadataRequest, 1),
		getRelatedSeriesTags(kavitaAPI.url, mangaId, requestManager, stateManager).catch(() => []),
	]);

	const seriesResult = typeof seriesResponse.data === 'string' ? JSON.parse(seriesResponse.data) : seriesResponse.data;
	const metadataResult = typeof metadataResponse.data === 'string' ? JSON.parse(metadataResponse.data) : metadataResponse.data;

	// exclude people tags for now
	const tagNames = ['genres', 'tags']
	const tagSections: TagSection[] = [];

	for (const tagName of tagNames) {
		const tags: Tag[] = [];

		for (const tag of (metadataResult[tagName] ?? [])) {
			tags.push(App.createTag({
				id: `${tagName}-${tag.id}`,
				label: tag.title
			}));
		}

		tagSections.push(App.createTagSection({
			id: tagName,
			label: tagName,
			tags: tags
		}));
	}

	let artists = [];
	for (const penciller of (metadataResult.pencillers ?? [])) {
		artists.push(penciller.name);
	}

	let authors = [];
	for (const writer of (metadataResult.writers ?? [])) {
		authors.push(writer.name);
	}

	const titles: string[] = [seriesResult.name];
	if (seriesResult.localizedName && !titles.includes(seriesResult.localizedName)) {
		titles.push(seriesResult.localizedName);
	}
	if (seriesResult.originalName && !titles.includes(seriesResult.originalName)) {
		titles.push(seriesResult.originalName);
	}

	// Kavita AgeRating: 12 = AdultsOnly18Plus, 13 = X18Plus, 14 = R18Plus
	const isAdult = typeof metadataResult.ageRating === 'number' && metadataResult.ageRating >= 12;

	return {
		image: `${kavitaAPI.url}/image/series-cover?seriesId=${mangaId}&apiKey=${kavitaAPI.key}`,
		artist: artists.join(', '),
		author: authors.join(', '),
		desc: (metadataResult.summary ?? '').replace(/<[^>]+>/g, ''),
		status: KAVITA_PUBLICATION_STATUS[metadataResult.publicationStatus] ?? 'Unknown',
		hentai: isAdult,
		titles: titles,
		rating: seriesResult.userRating,
		tags: tagSections.concat(relatedTags),
		//additionalInfo: Record<string, string>
	};
}

export function reqeustToString(request: Request): string {
	return JSON.stringify({
		url: request.url,
		data: request.data,
		method: request.method
	});
}

export function searchRequestToString(searchQuery: SearchRequest): string {
	return JSON.stringify({
		title: searchQuery.title,
		tags: searchQuery.includedTags?.map(tag => tag.id)
	});
}


//
// Kavya Setting State Methods
//
export const DEFAULT_VALUES: any = {
	kavitaAddress: 'https://demo.kavitareader.com',
	kavitaAPIUrl: 'https://demo.kavitareader.com/api',
	kavitaAPIKey: '',
	pageSize: 40,

	showOnDeck: true,
	showRecentlyUpdated: true,
	showNewlyAdded: true,
	showWantToRead: true,
	showCollections: true,
	showSmartFilters: false,
	excludeUnsupportedLibrary: false,
	
	enableRecursiveSearch: false
}

export async function getKavitaAPI(stateManager: SourceStateManager): Promise<{url: string, key: string}> {
	const kavitaAPIUrl = (await stateManager.retrieve('kavitaAPIUrl') as string | undefined) ?? DEFAULT_VALUES.kavitaAPIUrl;
	const kavitaAPIKey = (await stateManager.keychain.retrieve('kavitaAPIKey') as string | undefined) ?? DEFAULT_VALUES.kavitaAPIKey;

	return {url: kavitaAPIUrl, key: kavitaAPIKey};
}

export async function getAuthorization(stateManager: SourceStateManager): Promise<string> {
	const kavitaAPI = await getKavitaAPI(stateManager);
	const manager = App.createRequestManager({
		requestsPerSecond: 8,
		requestTimeout: 20000
	});
	const request = App.createRequest({
		url: `${kavitaAPI.url}/Plugin/authenticate`,
		param: `?apiKey=${kavitaAPI.key}&pluginName=Kava`,
		method: 'POST'
	});
	const response = await manager.schedule(request, 1);
	const token = typeof response.data === 'string' ? JSON.parse(response.data).token : undefined;

	return token ? `Bearer ${token}` : '';
}

export async function getOptions(
	stateManager: SourceStateManager
): Promise<{
	pageSize: number;
	showOnDeck: boolean;
	showRecentlyUpdated: boolean;
	showNewlyAdded: boolean;
	showWantToRead: boolean;
	showCollections: boolean;
	showSmartFilters: boolean;
	excludeUnsupportedLibrary: boolean;
	enableRecursiveSearch: boolean;
}> {
	const pageSize = (await stateManager.retrieve('pageSize') as number) ?? DEFAULT_VALUES.pageSize;
	const showOnDeck = (await stateManager.retrieve('showOnDeck') as boolean) ?? DEFAULT_VALUES.showOnDeck;
	const showRecentlyUpdated = (await stateManager.retrieve('showRecentlyUpdated') as boolean) ?? DEFAULT_VALUES.showRecentlyUpdated;
	const showNewlyAdded = (await stateManager.retrieve('showNewlyAdded') as boolean) ?? DEFAULT_VALUES.showNewlyAdded;
	const showWantToRead = (await stateManager.retrieve('showWantToRead') as boolean) ?? DEFAULT_VALUES.showWantToRead;
	const showCollections = (await stateManager.retrieve('showCollections') as boolean) ?? DEFAULT_VALUES.showCollections;
	const showSmartFilters = (await stateManager.retrieve('showSmartFilters') as boolean) ?? DEFAULT_VALUES.showSmartFilters;
	const excludeUnsupportedLibrary = (await stateManager.retrieve('excludeUnsupportedLibrary') as boolean) ?? DEFAULT_VALUES.excludeUnsupportedLibrary;

	const enableRecursiveSearch = (await stateManager.retrieve('enableRecursiveSearch') as boolean) ?? DEFAULT_VALUES.enableRecursiveSearch;

	return { pageSize, showOnDeck, showRecentlyUpdated, showNewlyAdded, showWantToRead, showCollections, showSmartFilters, excludeUnsupportedLibrary, enableRecursiveSearch };
}
