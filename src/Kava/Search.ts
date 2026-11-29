import {
	PartialSourceManga,
	Request,
	RequestManager,
	SearchRequest,
	SourceStateManager
} from '@paperback/types';
import { CacheManager } from './CacheManager';
import {
	KavitaRequestInterceptor,
	getExcludedLibraryIds,
	getKavitaAPI,
	getOptions,
	getServerUnavailableMangaTiles,
	searchRequestToString
} from './Common';

// Kavita FilterField enum values (Kavita v0.8+ / v0.9+ FilterV2Dto)
const FILTER_COMPARISON_CONTAINS = 5;
const FILTER_COMBINATION_AND = 1;
const FILTER_FIELD_TAGS = 6;
const FILTER_FIELD_COLLECTION_TAGS = 7;
const FILTER_FIELD_GENRES = 18;

// Maps Kavita PersonRole enum -> Kavita FilterField enum for /api/Series/all-v2
const KAVITA_PERSON_ROLE_TO_FILTER_FIELD: Record<string, number> = {
	'3': 17,  // Writer -> Writers
	'4': 16,  // Penciller -> Penciller
	'5': 15,  // Inker -> Inker
	'6': 14,  // Colorist -> Colorist
	'7': 13,  // Letterer -> Letterer
	'8': 12,  // CoverArtist -> CoverArtist
	'9': 11,  // Editor -> Editor
	'10': 10, // Publisher -> Publisher
	'11': 9,  // Character -> Characters
	'12': 8,  // Translator -> Translators
};

function buildFilterV2Body(statements: Array<{ comparison: number; field: number; value: string }>) {
	return JSON.stringify({
		statements,
		combination: FILTER_COMBINATION_AND,
		sortOptions: { sortField: 1, isAscending: true },
		limitTo: 0
	});
}

export async function searchRequest(
	searchQuery: SearchRequest,
	metadata: any,
	requestManager: RequestManager,
	interceptor: KavitaRequestInterceptor,
	stateManager: SourceStateManager,
	cacheManager: CacheManager
) {
	// This function is also called when the user search in an other source. It should not throw if the server is unavailable.
	if (!(await interceptor.isServerAvailable())) {
		return App.createPagedResults({
			results: getServerUnavailableMangaTiles(),
		});
	}
	
	const kavitaAPI = await getKavitaAPI(stateManager);
	const { enableRecursiveSearch, excludeUnsupportedLibrary, pageSize } = await getOptions(stateManager);
	const page: number = metadata?.page ?? 0;

	const excludeLibraryIds = excludeUnsupportedLibrary ? await getExcludedLibraryIds(kavitaAPI.url, requestManager) : [];

	const relatedTag = searchQuery.includedTags?.find(tag => /^related-series-[1-9]\d*$/.test(tag.id));
	if (relatedTag) {
		if (page > 0) return App.createPagedResults({ results: [] });

		const seriesId = relatedTag.id.slice('related-series-'.length);
		const response = await requestManager.schedule(App.createRequest({
			url: `${kavitaAPI.url}/Series/${seriesId}`,
			method: 'GET',
		}), 1);
		if (response.status !== 200) return App.createPagedResults({ results: [] });

		const series = JSON.parse(response.data ?? 'null');
		if (String(series?.id) !== seriesId || typeof series.name !== 'string' || excludeLibraryIds.includes(series.libraryId)) {
			return App.createPagedResults({ results: [] });
		}

		return App.createPagedResults({ results: [App.createPartialSourceManga({
			title: series.name,
			image: `${kavitaAPI.url}/image/series-cover?seriesId=${seriesId}&apiKey=${kavitaAPI.key}`,
			mangaId: seriesId,
		})] });
	}

	const titleSearchIds: string[] = [];
	
	const tagSearchTiles: PartialSourceManga[] = [];
	const titleSearchTiles: PartialSourceManga[] = [];

	let result: any = cacheManager.getCachedData(searchRequestToString(searchQuery));
	if (result === undefined) {
		if (typeof searchQuery.title === 'string' && searchQuery.title !== '') {			
			const titleRequest = App.createRequest({
				url: `${kavitaAPI.url}/Search/search`,
				param: `?queryString=${encodeURIComponent(searchQuery.title)}`,
				method: 'GET'
			});
	
			// We don't want to throw if the server is unavailable
			const titleResponse = await requestManager.schedule(titleRequest, 1);
			const titleResult = JSON.parse(titleResponse.data ?? '[]');
	
			for (const manga of titleResult.series) {
				if (excludeLibraryIds.includes(manga.libraryId)) {
					continue;
				}
	
				titleSearchIds.push(manga.seriesId);
				titleSearchTiles.push(
					App.createPartialSourceManga({
						title: manga.name,
						image: `${kavitaAPI.url}/image/series-cover?seriesId=${manga.seriesId}&apiKey=${kavitaAPI.key}`,
						mangaId: `${manga.seriesId}`,
						subtitle: undefined
					})
				);
			}
	
			if (enableRecursiveSearch) {
				const tagNames: string[] = ['persons', 'genres', 'tags'];

				for (const tagName of tagNames) {
					for (const item of (titleResult[tagName] ?? [])) {
						const statements: Array<{ comparison: number; field: number; value: string }> = [];

						switch (tagName) {
							case 'persons': {
								const roles: number[] = Array.isArray(item.roles) && item.roles.length > 0
									? item.roles
									: (item.role !== undefined ? [item.role] : []);
								for (const role of roles) {
									const field = KAVITA_PERSON_ROLE_TO_FILTER_FIELD[String(role)];
									if (field !== undefined) {
										statements.push({ comparison: FILTER_COMPARISON_CONTAINS, field, value: `${item.id}` });
									}
								}
								break;
							}
							case 'genres':
								statements.push({ comparison: FILTER_COMPARISON_CONTAINS, field: FILTER_FIELD_GENRES, value: `${item.id}` });
								break;
							case 'tags':
								statements.push({ comparison: FILTER_COMPARISON_CONTAINS, field: FILTER_FIELD_TAGS, value: `${item.id}` });
								break;
						}

						if (statements.length === 0) continue;

						const titleTagRequest: Request = App.createRequest({
							url: `${kavitaAPI.url}/Series/all-v2`,
							data: buildFilterV2Body(statements),
							method: 'POST'
						});

						const titleTagResponse = await requestManager.schedule(titleTagRequest, 1);
						const titleTagResult = JSON.parse(titleTagResponse.data ?? '[]');

						for (const manga of titleTagResult) {
							if (excludeLibraryIds.includes(manga.libraryId)) {
								continue;
							}
							if (!titleSearchIds.includes(manga.id)) {
								titleSearchIds.push(manga.id);
								titleSearchTiles.push(
									App.createPartialSourceManga({
										title: manga.name,
										image: `${kavitaAPI.url}/image/series-cover?seriesId=${manga.id}&apiKey=${kavitaAPI.key}`,
										mangaId: `${manga.id}`,
										subtitle: undefined
									})
								);
							}
						}
					}
				}
			}
		}

		if (searchQuery.includedTags && searchQuery.includedTags.length > 0) {
			const fieldValues: Record<number, number[]> = {};
			const peopleTags: string[] = [];

			const addFieldValue = (field: number, id: number) => {
				if (!fieldValues[field]) fieldValues[field] = [];
				if (!fieldValues[field]!.includes(id)) fieldValues[field]!.push(id);
			};

			for (const tag of searchQuery.includedTags) {
				const [prefix, rawId] = tag.id.split('-');
				switch (prefix) {
					case 'people':
						peopleTags.push(tag.label);
						break;
					case 'genres':
						addFieldValue(FILTER_FIELD_GENRES, parseInt(rawId ?? '0'));
						break;
					case 'tags':
						addFieldValue(FILTER_FIELD_TAGS, parseInt(rawId ?? '0'));
						break;
					case 'collections':
						addFieldValue(FILTER_FIELD_COLLECTION_TAGS, parseInt(rawId ?? '0'));
						break;
				}
			}

			if (peopleTags.length > 0) {
				const peopleRequest = App.createRequest({
					url: `${kavitaAPI.url}/Metadata/people`,
					method: 'GET'
				});

				const peopleResponse = await requestManager.schedule(peopleRequest, 1);
				const peopleResult = JSON.parse(peopleResponse.data ?? '[]');

				for (const person of peopleResult) {
					if (peopleTags.includes(person.name)) {
						const roles: number[] = Array.isArray(person.roles) && person.roles.length > 0
							? person.roles
							: (person.role !== undefined ? [person.role] : []);
						for (const role of roles) {
							const field = KAVITA_PERSON_ROLE_TO_FILTER_FIELD[String(role)];
							if (field !== undefined) {
								addFieldValue(field, person.id);
							}
						}
					}
				}
			}

			const statements = Object.entries(fieldValues).map(([field, ids]) => ({
				comparison: FILTER_COMPARISON_CONTAINS,
				field: parseInt(field),
				value: ids.join(',')
			}));

			if (statements.length > 0) {
				const tagRequest = App.createRequest({
					url: `${kavitaAPI.url}/Series/all-v2`,
					data: buildFilterV2Body(statements),
					method: 'POST'
				});

				const tagResponse = await requestManager.schedule(tagRequest, 1);
				const tagResult = JSON.parse(tagResponse.data ?? '[]');

				for (const manga of tagResult) {
					if (excludeLibraryIds.includes(manga.libraryId)) {
						continue;
					}
					tagSearchTiles.push(
						App.createPartialSourceManga({
							title: manga.name,
							image: `${kavitaAPI.url}/image/series-cover?seriesId=${manga.id}&apiKey=${kavitaAPI.key}`,
							mangaId: `${manga.id}`,
							subtitle: undefined
						})
					);
				}
			}
		}
	
		result = (tagSearchTiles.length > 0 && titleSearchTiles.length > 0) ? tagSearchTiles.filter((value) => titleSearchTiles.some((target) => target.image === value.image)) : titleSearchTiles.concat(tagSearchTiles)
		cacheManager.setCachedData(searchRequestToString(searchQuery), result)
	}

	result = result.slice(page * pageSize, (page + 1) * pageSize);
	metadata = result.length === 0 ? undefined : { page: page + 1 };

	return App.createPagedResults({
		results: result,
		metadata: metadata
	});
}
