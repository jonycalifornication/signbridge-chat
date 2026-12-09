/**
 * Каким аватаром рисовать видео.
 *
 * Раньше генератор аватар не выбирал: страница виджета показывала того, кто в
 * каталоге CMS отмечен «по умолчанию», а сервер считал, что это Aibek. 09.12.2026
 * в CMS аватаром по умолчанию сделали другого, и куски одного длинного видео,
 * снятые до и после, вышли с разными аватарами. Кэш при этом записывал «аватар
 * не указан» как Aibek и мог вернуть кусок со старым аватаром в ролик с новым.
 *
 * Теперь имя решается до рендера. Если имя передали, проверяем, что такой
 * аватар есть в каталоге (иначе 400, а не видео с чужим). Если не передали,
 * берём из каталога аватара по умолчанию и называем его по имени. Это имя идёт
 * в ключ кэша и в адрес страницы (`?avatar=`), а страница проверяет, что
 * показала именно его.
 *
 * Каталог тот же, что видит виджет: `GET {шлюз}/cms/avatars` с ключом генератора.
 *
 * @module server/avatar-catalog
 */

/** Сколько держать каталог, мс. Шлюз кэширует его столько же. */
export const CATALOG_TTL_MS = 5 * 60 * 1000;
/** Через сколько повторить запрос, если каталог не пришёл, мс. */
export const CATALOG_RETRY_MS = 30 * 1000;
/** Предел длины имени аватара, как у проверки запроса. */
export const AVATAR_NAME_MAX = 50;

/** Такого аватара в каталоге нет — запрос неверный, рендерить нечего. */
export class UnknownAvatarError extends Error {
    /**
     * @param {string} name
     * @param {string[]} known имена из каталога
     */
    constructor(name, known) {
        super(`unknown avatar "${name}"`);
        this.name = 'UnknownAvatarError';
        this.avatar = name;
        this.known = known;
        this.status = 400;
    }
}

/**
 * Ответ `cms/avatars` → `[{ name, isDefault }]`. Шлюз отдаёт массив; обёртку
 * `{ avatars | items | data }` тоже принимаем.
 * @param {unknown} payload
 * @returns {{ name: string, isDefault: boolean }[]}
 */
export function normalizeCatalog(payload) {
    const list = Array.isArray(payload)
        ? payload
        : (payload && (payload.avatars || payload.items || payload.data)) || [];
    if (!Array.isArray(list)) return [];
    return list
        .filter((item) => item && typeof item.name === 'string' && item.name.length > 0)
        .map((item) => ({ name: item.name, isDefault: item.is_default === true }));
}

/**
 * Имя аватара из запроса: строка без краевых пробелов, пустая = не указан.
 * @param {unknown} value
 * @returns {string}
 */
export function requestedAvatarName(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * @param {object} options
 * @param {() => Promise<unknown>} options.fetchCatalog запрос каталога (ответ шлюза)
 * @param {() => number} [options.now]
 * @param {number} [options.ttlMs]
 * @param {number} [options.retryMs]
 * @param {(msg: string) => void} [options.warn]
 */
export function createAvatarCatalog({
    fetchCatalog,
    now = Date.now,
    ttlMs = CATALOG_TTL_MS,
    retryMs = CATALOG_RETRY_MS,
    warn = (msg) => console.warn(msg),
}) {
    /** Последний удачный каталог: переживает сбой шлюза. */
    let lastGood = null;
    /** Когда запрашивать снова. */
    let freshUntil = 0;
    let inFlight = null;

    async function refresh() {
        try {
            const avatars = normalizeCatalog(await fetchCatalog());
            if (!avatars.length) throw new Error('каталог пустой');
            lastGood = avatars;
            freshUntil = now() + ttlMs;
        } catch (error) {
            // Прошлый каталог лучше, чем никакого: аватары меняются редко.
            freshUntil = now() + retryMs;
            warn(`[Avatars] Каталог аватаров не получен: ${error.message}` +
                (lastGood ? ' — беру прошлый.' : ''));
        }
    }

    /** @returns {Promise<{ name: string, isDefault: boolean }[] | null>} null — каталога нет */
    async function list() {
        if (now() >= freshUntil) {
            if (!inFlight) inFlight = refresh().finally(() => { inFlight = null; });
            await inFlight;
        }
        return lastGood;
    }

    /**
     * Аватар для рендера.
     * @param {unknown} requested имя из запроса
     * @returns {Promise<{ name: string|null, source: 'request'|'request-unverified'|'catalog-default'|'unavailable' }>}
     *   `name: null` — не указан, а каталога нет: аватара выберет страница, кэш не трогать.
     * @throws {UnknownAvatarError} имя указано, а в каталоге такого нет
     */
    async function resolve(requested) {
        const name = requestedAvatarName(requested);
        const avatars = await list();
        if (name) {
            if (!avatars) return { name, source: 'request-unverified' };
            if (!avatars.some((avatar) => avatar.name === name)) {
                throw new UnknownAvatarError(name, avatars.map((avatar) => avatar.name));
            }
            return { name, source: 'request' };
        }
        if (!avatars) return { name: null, source: 'unavailable' };
        const fallback = avatars.find((avatar) => avatar.isDefault) || avatars[0];
        return { name: fallback.name, source: 'catalog-default' };
    }

    return { list, resolve };
}
