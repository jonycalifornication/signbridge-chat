import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
    DEFAULT_GATE_GLOSSES,
    buildKey,
    clearRejected,
    findRejected,
    gatePlaybackHints,
    judgeGate,
    markRejected,
    readLastGate,
    readRejected,
    writeLastGate,
} from '../../src/server/mirror-gate.js';

describe('тестовая генерация гейта', () => {
    it('кусок длинный: десятки жестов, а не один, как прежний пробный рендер', () => {
        expect(DEFAULT_GATE_GLOSSES.split(/\s+/).length).toBeGreaterThanOrEqual(30);
    });

    it('подсказки показа совпадают по длине с последовательностью — иначе генератор их выбросит', () => {
        const { speeds, pauses } = gatePlaybackHints(40);
        expect(speeds).toHaveLength(40);
        expect(pauses).toHaveLength(40);
    });

    it('скорости разные и в пределах синхронизатора портала, паузы есть, после последнего — нет', () => {
        const { speeds, pauses } = gatePlaybackHints(40);
        expect(new Set(speeds).size).toBeGreaterThan(3);
        expect(Math.min(...speeds)).toBeGreaterThanOrEqual(0.5);
        expect(Math.max(...speeds)).toBeLessThanOrEqual(2.5);
        expect(pauses.filter((p) => p > 0).length).toBeGreaterThan(2);
        expect(gatePlaybackHints(14).pauses[13]).toBe(0);
    });

    it('пустая последовательность — пустые подсказки', () => {
        expect(gatePlaybackHints(0)).toEqual({ speeds: [], pauses: [] });
        expect(gatePlaybackHints(undefined)).toEqual({ speeds: [], pauses: [] });
    });
});

describe('вердикт гейта', () => {
    const healthy = { renderMs: 30000, videoSeconds: 95, hasGPU: true, referenceSeconds: 94 };

    it('здоровый рендер проходит без предупреждений', () => {
        expect(judgeGate(healthy)).toEqual({ passed: true, reason: null, warnings: [] });
    });

    it('ошибка рендера (таймаут, зависшая запись) — не пройден', () => {
        const verdict = judgeGate({ ...healthy, error: 'Render timeout: exceeded 240 seconds' });
        expect(verdict.passed).toBe(false);
        expect(verdict.reason).toMatch(/Render timeout/);
    });

    it('запись ползёт (часы держатся на каждом событии) — не пройден, даже если уложилась в предел', () => {
        // Так было 09.12 с виджетом prod-v1.0.70 и старым прогревом: жест за 30–150 с.
        const verdict = judgeGate({ ...healthy, renderMs: 200000 });
        expect(verdict.passed).toBe(false);
        expect(verdict.reason).toMatch(/медленнее реального времени/);
    });

    it('на процессоре скорость не судим: там рендер медленнее по природе', () => {
        expect(judgeGate({ ...healthy, renderMs: 200000, hasGPU: false }).passed).toBe(true);
    });

    it('ролик вдвое короче прошлого прогона — показ оборвался, не пройден', () => {
        const verdict = judgeGate({ ...healthy, videoSeconds: 3 });
        expect(verdict.passed).toBe(false);
        expect(verdict.reason).toMatch(/короче/);
    });

    it('без прошлого прогона короткий ролик тоже не проходит', () => {
        expect(judgeGate({ ...healthy, referenceSeconds: null, videoSeconds: 3 }).passed).toBe(false);
        expect(judgeGate({ ...healthy, referenceSeconds: null }).passed).toBe(true);
    });

    it('пустой ролик — не пройден', () => {
        expect(judgeGate({ ...healthy, videoSeconds: 0 }).passed).toBe(false);
    });

    it('длина ушла больше чем на 10% — проходит, но с предупреждением о тайминге', () => {
        const verdict = judgeGate({ ...healthy, videoSeconds: 110 });
        expect(verdict.passed).toBe(true);
        expect(verdict.warnings).toHaveLength(1);
        expect(verdict.warnings[0]).toMatch(/тайминг/);
        expect(judgeGate({ ...healthy, videoSeconds: 100 }).warnings).toEqual([]);
    });
});

describe('память о забракованных сборках', () => {
    let root;
    const build = (etag) => ({
        entryLastModified: 'Wed, 09 Dec 2026 09:18:45 GMT',
        syncedAt: '2026-12-09T09:21:41.657Z',
        files: [{ path: 'embed.html', bytes: 10, etag }, { path: 'widget.js', bytes: 20, etag: '"w"' }],
    });

    beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-gate-')); });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it('отпечаток сборки — по файлам, размерам и etag', () => {
        expect(buildKey(build('"a"'))).not.toBe(buildKey(build('"b"')));
        expect(buildKey(build('"a"'))).toBe(buildKey(build('"a"')));
        expect(buildKey(null)).toBeNull();
    });

    it('забракованная сборка узнаётся при следующей синхронизации, другая — нет', () => {
        markRejected(root, build('"a"'), 'рендер медленнее реального времени');
        expect(findRejected(root, build('"a"'))?.reason).toBe('рендер медленнее реального времени');
        expect(findRejected(root, build('"b"'))).toBeNull();
    });

    it('память переживает перезапуск: лежит файлом в корне зеркала', () => {
        markRejected(root, build('"a"'), 'откат вручную');
        expect(readRejected(root)).toHaveLength(1);
        expect(fs.existsSync(path.join(root, 'rejected.json'))).toBe(true);
    });

    it('брак снимается, когда сборка прошла гейт по принудительной синхронизации', () => {
        markRejected(root, build('"a"'), 'откат вручную');
        clearRejected(root, build('"a"'));
        expect(findRejected(root, build('"a"'))).toBeNull();
    });

    it('повторный брак той же сборки не плодит записей, старые вытесняются', () => {
        markRejected(root, build('"a"'), 'раз');
        markRejected(root, build('"a"'), 'два');
        expect(readRejected(root)).toHaveLength(1);
        expect(readRejected(root)[0].reason).toBe('два');
        for (let i = 0; i < 30; i++) markRejected(root, build(`"${i}"`), 'x');
        expect(readRejected(root).length).toBeLessThanOrEqual(20);
    });

    it('нет файла или он битый — брака нет, синхронизация не падает', () => {
        expect(readRejected(root)).toEqual([]);
        fs.writeFileSync(path.join(root, 'rejected.json'), '{oops');
        expect(readRejected(root)).toEqual([]);
    });

    it('итог последнего прогона пишется и читается для статуса', () => {
        expect(readLastGate(root)).toBeNull();
        writeLastGate(root, { passed: false, reason: 'x' });
        expect(readLastGate(root)).toEqual({ passed: false, reason: 'x' });
    });
});
