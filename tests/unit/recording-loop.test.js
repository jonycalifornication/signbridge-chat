/**
 * Цикл записи кончается вместе с записью, а не когда опустеет очередь таймеров.
 *
 * Виджет может держать вечные таймеры (с prod-v1.0.66 — сторож жеста, который
 * перевзводит себя на остановленном действии). Если цикл ждёт пустой очереди,
 * запись не кончается никогда и задача висит на 80% до таймаута рендера.
 *
 * Цикл живёт внутри async-функции страницы и без импортов, поэтому проверяем
 * его условие прямо в исходнике — как `frame-size` и `frame-spikes`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(__dirname, '../../src/headless/inject-renderer.js'), 'utf8');

function encodingLoopCondition() {
    const start = source.indexOf('const encodingPromise = (async () => {');
    expect(start, 'в inject-renderer.js нет цикла записи').toBeGreaterThan(-1);
    const loop = source.slice(start).match(/while \(([^)]*)\) \{/);
    expect(loop, 'у цикла записи нет while').not.toBeNull();
    return loop[1].trim();
}

describe('цикл записи', () => {
    it('держится только за флаг записи', () => {
        expect(encodingLoopCondition()).toBe('isEncoding');
    });

    it('не ждёт очередь таймеров страницы', () => {
        expect(encodingLoopCondition()).not.toMatch(/pendingTimeouts/);
    });

    it('флаг снимает таймер хвоста — без него цикл не кончился бы', () => {
        expect(source).toMatch(/fireAt: virtualTime \+ tailMs,\s*cb: \(\) => \{ isEncoding = false; \}/);
    });
});
