export function parseAniListData<Data>(payload: unknown): Data {
    const result = (typeof payload === 'string' ? JSON.parse(payload) : payload) as {
        data?: Data
        errors?: { status?: number }[]
    } | null | undefined

    if (result?.errors?.length) {
        const status = result.errors[0]?.status
        throw new Error(status ? `AniList rejected the request (${status})` : 'AniList rejected the request')
    }
    if (result?.data == null) throw new Error('AniList returned no data')
    return result.data
}
