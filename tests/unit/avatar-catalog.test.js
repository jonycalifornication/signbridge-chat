import { describe, expect, it, vi } from 'vitest';

import {
    UnknownAvatarError,
    createAvatarCatalog,
    normalizeCatalog,
} from '../../src/server/avatar-catalog.js';

/** Ответ шлюза, как 09.12.2026: по умолчанию — не Aibek. */
const CATALOG = [
    { name: 'Aibek', is_default: false, is_visible: true },
    { name: 'Ainaz', is_default: false, is_visible: true },
    { name: 'Ainaz 2.0', is_default: true, is_visible: true },
];

function catalogWith(fetchCatalog, extra = {}) {
    let clock = 0;
    const catalog = createAvatarCatalog({ fetchCatalog, now: () => clock, warn: () => {}, ...extra });
    return { catalog, tick: (ms) => { clock += ms; } };
}

describe('каталог аватаров', () => {
    it('аватар не указан — берём того, кто в каталоге по умолчанию, и называем по имени', async () => {
        const { catalog } = catalogWith(async () => CATALOG);
        expect(await catalog.resolve(undefined)).toEqual({ name: 'Ainaz 2.0', source: 'catalog-default' });
    });

    it('без отметки «по умолчанию» — первый в списке, как у виджета', async () => {
        const { catalog } = catalogWith(async () => CATALOG.map((a) => ({ ...a, is_default: false })));
        expect((await catalog.resolve('')).name).toBe('Aibek');
    });

    it('указанный аватар рисуется он, даже если по умолчанию другой', async () => {
        const { catalog } = catalogWith(async () => CATALOG);
        expect(await catalog.resolve('Aibek')).toEqual({ name: 'Aibek', source: 'request' });
        expect((await catalog.resolve('  Ainaz  ')).name).toBe('Ainaz');
    });

    it('неизвестный аватар — ошибка запроса со списком, а не видео с чужим', async () => {
        const { catalog } = catalogWith(async () => CATALOG);
        const error = await catalog.resolve('Alicia').catch((e) => e);
        expect(error).toBeInstanceOf(UnknownAvatarError);
        expect(error.status).toBe(400);
        expect(error.known).toEqual(['Aibek', 'Ainaz', 'Ainaz 2.0']);
    });

    it('имя сравнивается точно, как у виджета', async () => {
        const { catalog } = catalogWith(async () => CATALOG);
        await expect(catalog.resolve('aibek')).rejects.toBeInstanceOf(UnknownAvatarError);
    });

    it('каталог держится 5 минут и не запрашивается на каждый кусок', async () => {
        const fetchCatalog = vi.fn(async () => CATALOG);
        const { catalog, tick } = catalogWith(fetchCatalog);
        await Promise.all([catalog.resolve('Aibek'), catalog.resolve(undefined), catalog.resolve('Ainaz')]);
        tick(4 * 60 * 1000);
        await catalog.resolve('Aibek');
        expect(fetchCatalog).toHaveBeenCalledTimes(1);
        tick(2 * 60 * 1000);
        await catalog.resolve('Aibek');
        expect(fetchCatalog).toHaveBeenCalledTimes(2);
    });

    it('шлюз упал — берём прошлый каталог и скоро спрашиваем снова', async () => {
        const fetchCatalog = vi.fn(async () => CATALOG);
        const { catalog, tick } = catalogWith(fetchCatalog);
        await catalog.resolve(undefined);
        fetchCatalog.mockRejectedValueOnce(new Error('HTTP 502'));
        tick(6 * 60 * 1000);
        expect((await catalog.resolve(undefined)).name).toBe('Ainaz 2.0');
        await expect(catalog.resolve('Alicia')).rejects.toBeInstanceOf(UnknownAvatarError);
        tick(31 * 1000);
        await catalog.resolve(undefined);
        expect(fetchCatalog).toHaveBeenCalledTimes(3);
    });

    it('каталога не было ни разу — указанный аватар пропускаем непроверенным, неуказанный оставляем странице', async () => {
        const { catalog } = catalogWith(async () => { throw new Error('timeout'); });
        expect(await catalog.resolve('Aibek')).toEqual({ name: 'Aibek', source: 'request-unverified' });
        expect(await catalog.resolve(undefined)).toEqual({ name: null, source: 'unavailable' });
    });

    it('пустой каталог — как отсутствующий', async () => {
        const { catalog } = catalogWith(async () => []);
        expect((await catalog.resolve(undefined)).source).toBe('unavailable');
    });
});

describe('разбор ответа каталога', () => {
    it('массив и обёртки', () => {
        expect(normalizeCatalog(CATALOG)).toEqual([
            { name: 'Aibek', isDefault: false },
            { name: 'Ainaz', isDefault: false },
            { name: 'Ainaz 2.0', isDefault: true },
        ]);
        expect(normalizeCatalog({ avatars: [{ name: 'Aibek' }] })).toEqual([{ name: 'Aibek', isDefault: false }]);
    });

    it('мусор отбрасывается', () => {
        expect(normalizeCatalog(null)).toEqual([]);
        expect(normalizeCatalog({ avatars: 'x' })).toEqual([]);
        expect(normalizeCatalog([{ name: '' }, null, { id: 1 }, { name: 'Aibek' }])).toEqual([{ name: 'Aibek', isDefault: false }]);
    });
});
