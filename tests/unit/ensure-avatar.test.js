/**
 * Страница рендера показывает запрошенного аватара — или падает.
 *
 * 09.12.2026 в CMS сменили аватар по умолчанию, и куски одного видео вышли с
 * разными аватарами: генератор имени не называл и считал, что по умолчанию
 * всегда Aibek, поэтому явный запрос Aibek даже не грузил.
 *
 * `ensureAvatar` живёт в странице без импортов, поэтому берём её прямо из
 * `inject-renderer.js`, как `warmup-waits`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(__dirname, '../../src/headless/inject-renderer.js'), 'utf8');

function liftEnsureAvatar() {
    const start = source.indexOf('    async function ensureAvatar(');
    expect(start, 'в inject-renderer.js нет ensureAvatar').toBeGreaterThan(-1);
    const end = source.indexOf('\n    }\n', start);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end + '\n    }'.length);
    return new Function('waitFor', `${body}\nreturn ensureAvatar;`)(
        async (predicate) => {
            for (let i = 0; i < 100 && !predicate(); i++) await Promise.resolve();
            if (!predicate()) throw new Error('не дождались');
        },
    );
}

/** Виджет с тем же контрактом, что prod-v1.0.70: каталог, setAvatar, показ. */
function widgetStub({ shown = 'Ainaz 2.0', catalog = ['Aibek', 'Ainaz', 'Ainaz 2.0'], withSetAvatar = true } = {}) {
    const calls = [];
    const widget = {
        currentAvatarName: shown,
        currentVrm: { name: shown },
        playback: {
            stopped: false,
            stop() { calls.push('stop'); this.stopped = true; },
            begin() { calls.push('begin'); this.stopped = false; },
        },
        async loadModelByName(name) {
            calls.push(`load:${name}`);
            if (!catalog.includes(name)) return;
            widget.currentAvatarName = name;
            widget.currentVrm = { name };
        },
    };
    if (withSetAvatar) {
        widget.setAvatar = async (name) => {
            calls.push(`set:${name}`);
            if (!catalog.includes(name)) return { ok: false, name: widget.currentAvatarName, error: 'unknown avatar' };
            if (name === widget.currentAvatarName) return { ok: true, name };
            widget.playback.stop();
            await widget.loadModelByName(name);
            return { ok: true, name };
        };
    }
    return { widget, calls };
}

describe('аватар на странице рендера', () => {
    const ensureAvatar = liftEnsureAvatar();

    it('виджет уже показал запрошенного (?avatar=) — ничего не перегружаем', async () => {
        const { widget, calls } = widgetStub({ shown: 'Aibek' });
        await ensureAvatar(widget, 'Aibek');
        expect(calls).toEqual([]);
    });

    it('запрошен Aibek, а по умолчанию другой — Aibek всё равно грузится', async () => {
        const { widget, calls } = widgetStub({ shown: 'Ainaz 2.0' });
        const vrm = await ensureAvatar(widget, 'Aibek');
        expect(vrm).toEqual({ name: 'Aibek' });
        expect(calls).toContain('set:Aibek');
    });

    it('после смены аватара показ не остаётся остановленным — иначе прогрев не разберёт клипы', async () => {
        const { widget, calls } = widgetStub({ shown: 'Ainaz 2.0' });
        await ensureAvatar(widget, 'Ainaz');
        expect(widget.playback.stopped).toBe(false);
        expect(calls.slice(-1)).toEqual(['begin']);
    });

    it('аватара нет в каталоге виджета — ошибка, а не видео с аватаром по умолчанию', async () => {
        const { widget } = widgetStub({ shown: 'Ainaz 2.0' });
        await expect(ensureAvatar(widget, 'Alicia')).rejects.toThrow(/Alicia/);
    });

    it('старый виджет без setAvatar: грузим напрямую и всё равно проверяем', async () => {
        const ok = widgetStub({ shown: 'Ainaz 2.0', withSetAvatar: false });
        await ensureAvatar(ok.widget, 'Aibek');
        expect(ok.widget.currentAvatarName).toBe('Aibek');

        const bad = widgetStub({ shown: 'Ainaz 2.0', withSetAvatar: false });
        await expect(ensureAvatar(bad.widget, 'Alicia')).rejects.toThrow(/not shown/);
    });

    it('аватар не указан (каталога у сервера не было) — оставляем выбор виджета', async () => {
        const { widget, calls } = widgetStub({ shown: 'Ainaz 2.0' });
        expect(await ensureAvatar(widget, undefined)).toEqual({ name: 'Ainaz 2.0' });
        expect(calls).toEqual([]);
    });
});
