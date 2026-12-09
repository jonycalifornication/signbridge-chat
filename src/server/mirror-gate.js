/**
 * Гейт новой сборки аватара: тестовая генерация перед тем, как сборка заменит
 * зеркало, на котором рендерятся видео пользователей.
 *
 * Раньше сборку проверял рендер одного жеста на секунду. Он пропустил две
 * поломки подряд (09.12.2026): виджет prod-v1.0.66 держал вечные таймеры, и
 * запись не кончалась; prod-v1.0.70 вместе с прогревом кэша заставлял часы
 * записи стоять по 3 с на каждом событии. Обе видны только на длинном куске:
 * сторож жеста срабатывает через длину клипа + 2 с реального времени, а рендер
 * одного жеста кончался раньше.
 *
 * Гейт рендерит кусок примерно как кусок портала — десятки жестов, дактиль,
 * разные скорости, паузы — и судит:
 *   - не прошёл: рендер упал или вышел за предел времени; на GPU шёл медленнее
 *     реального времени (здоровый — около четверти); ролик вдвое короче
 *     прошлого прогона (показ оборвался);
 *   - прошёл с предупреждением: длина ролика ушла от прошлого прогона больше
 *     чем на 10% — тайминг виджета поменялся, s2a считает укладку по нему.
 *
 * Забракованная сборка запоминается (`rejected.json` в корне зеркала): частая
 * проверка выката не гоняет её по кругу, а ручной откат не отменяется
 * следующей синхронизацией. Принудительная синхронизация (`force`) гейт всё
 * равно проходит, но мимо памяти о браке.
 *
 * @module server/mirror-gate
 */

import fs from 'fs';
import path from 'path';

/**
 * Глоссы тестовой генерации: 13 глоссов KSL (ҚАБЫЛ уходит в дактиль) три раза
 * и слово в конце — около 40 жестов, ролик порядка минуты.
 */
export const DEFAULT_GATE_GLOSSES = [
    ...Array(3).fill('СӘЛЕМЕТСІЗ_БЕ ҚҰРМЕТТІ СТУДЕНТ ЖҰМЫС БАҒЫТ САЯСАТ БАСҚАРУ ӘДІС ӨЗГЕРУ ОСЫ МЕМЛЕКЕТ ШЕШІМ ҚАБЫЛ'),
    'ТЕКСЕРУ',
].join(' ');

/** Предел времени тестовой генерации, мс. Здоровый рендер — около 30 с. */
export const DEFAULT_GATE_TIMEOUT_MS = 240000;

/** Скорости жестов по кругу — как у синхронизатора портала (0.5…2.5). */
const GATE_SPEEDS = [1, 1.5, 0.75, 2, 1.25, 0.5, 2.5];
/** Пауза после каждого PAUSE_EVERY-го жеста, с — как тишина между фразами. */
const PAUSE_EVERY = 7;
const PAUSE_SECONDS = 0.6;

/** Ролик короче этой доли прошлого прогона — показ оборвался. */
const MIN_LENGTH_SHARE = 0.5;
/** Без прошлого прогона: короче этого ролик из ~40 жестов быть не может, с. */
const MIN_SECONDS_WITHOUT_REFERENCE = 20;
/** Отклонение длины от прошлого прогона, после которого — предупреждение. */
const LENGTH_DRIFT_WARN = 0.1;

/**
 * Позиционные подсказки показа под длину последовательности плана.
 * @param {number} length число жестов в последовательности
 * @returns {{ speeds: number[], pauses: number[] }}
 */
export function gatePlaybackHints(length) {
    const n = Math.max(0, Math.floor(Number(length) || 0));
    const speeds = Array.from({ length: n }, (_, i) => GATE_SPEEDS[i % GATE_SPEEDS.length]);
    const pauses = Array.from({ length: n }, (_, i) => ((i + 1) % PAUSE_EVERY === 0 && i < n - 1 ? PAUSE_SECONDS : 0));
    return { speeds, pauses };
}

/**
 * Вердикт гейта по итогам тестовой генерации.
 * @param {object} run
 * @param {string|null} [run.error] ошибка рендера (таймаут, упавшая страница)
 * @param {number} [run.renderMs] сколько шёл рендер, мс
 * @param {number} [run.videoSeconds] длина ролика, с
 * @param {boolean} [run.hasGPU] рендер на карте (на процессоре скорость не судим)
 * @param {number|null} [run.referenceSeconds] длина ролика прошлого прошедшего прогона
 * @returns {{ passed: boolean, reason: string|null, warnings: string[] }}
 */
export function judgeGate({ error = null, renderMs = 0, videoSeconds = 0, hasGPU = true, referenceSeconds = null } = {}) {
    if (error) return { passed: false, reason: `рендер не прошёл: ${error}`, warnings: [] };
    if (!(videoSeconds > 0)) return { passed: false, reason: 'ролик пустой или не читается', warnings: [] };
    const reference = Number(referenceSeconds) > 0 ? Number(referenceSeconds) : null;
    const minimum = reference ? reference * MIN_LENGTH_SHARE : MIN_SECONDS_WITHOUT_REFERENCE;
    if (videoSeconds < minimum) {
        return {
            passed: false,
            reason: `ролик ${videoSeconds.toFixed(1)} с — короче ${minimum.toFixed(1)} с` + (reference ? ` (прошлый прогон ${reference.toFixed(1)} с)` : ''),
            warnings: [],
        };
    }
    // Длина — раньше скорости: оборванный показ даёт короткий ролик, и
    // «медленнее реального времени» тогда назвало бы не ту причину.
    if (hasGPU && renderMs > videoSeconds * 1000) {
        return {
            passed: false,
            reason: `рендер медленнее реального времени: ${(renderMs / 1000).toFixed(1)} с на ${videoSeconds.toFixed(1)} с видео`,
            warnings: [],
        };
    }
    const warnings = [];
    if (reference) {
        const drift = (videoSeconds - reference) / reference;
        if (Math.abs(drift) > LENGTH_DRIFT_WARN) {
            warnings.push(`длина ролика ${videoSeconds.toFixed(1)} с против ${reference.toFixed(1)} с в прошлом прогоне (${drift > 0 ? '+' : ''}${(drift * 100).toFixed(0)}%) — тайминг виджета поменялся`);
        }
    }
    return { passed: true, reason: null, warnings };
}

/**
 * Отпечаток сборки: файлы, размеры, etag — то же, по чему зеркало решает,
 * поменялась ли сборка.
 * @param {object|null} manifest
 * @returns {string|null}
 */
export function buildKey(manifest) {
    if (!manifest || !Array.isArray(manifest.files)) return null;
    return manifest.files.map((f) => `${f.path}:${f.bytes}:${f.etag || ''}`).join('|');
}

const REJECTED_FILE = 'rejected.json';
/** Сколько забракованных сборок помнить — старые выкаты больше не придут. */
const REJECTED_LIMIT = 20;

/** @param {string} root корень зеркала */
export function readRejected(root) {
    try {
        const list = JSON.parse(fs.readFileSync(path.join(root, REJECTED_FILE), 'utf8'));
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

function writeRejected(root, list) {
    fs.mkdirSync(root, { recursive: true });
    const file = path.join(root, REJECTED_FILE);
    const scratch = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(scratch, JSON.stringify(list.slice(-REJECTED_LIMIT), null, 2), 'utf8');
    fs.renameSync(scratch, file);
}

/**
 * Запомнить сборку как забракованную.
 * @param {string} root
 * @param {object} manifest манифест сборки
 * @param {string} reason почему
 */
export function markRejected(root, manifest, reason) {
    const key = buildKey(manifest);
    if (!key) return;
    const list = readRejected(root).filter((item) => item.key !== key);
    list.push({
        key,
        reason,
        at: new Date().toISOString(),
        entryLastModified: manifest.entryLastModified || null,
        syncedAt: manifest.syncedAt || null,
    });
    writeRejected(root, list);
}

/** Забракована ли сборка. @returns {object|null} запись о браке */
export function findRejected(root, manifest) {
    const key = buildKey(manifest);
    if (!key) return null;
    return readRejected(root).find((item) => item.key === key) || null;
}

/** Снять брак со сборки (она прошла гейт по принудительной синхронизации). */
export function clearRejected(root, manifest) {
    const key = buildKey(manifest);
    if (!key) return;
    const list = readRejected(root);
    const left = list.filter((item) => item.key !== key);
    if (left.length !== list.length) writeRejected(root, left);
}

const LAST_GATE_FILE = 'last-gate.json';

/** Итог последнего прогона гейта — для статуса зеркала. */
export function writeLastGate(root, result) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, LAST_GATE_FILE), JSON.stringify(result, null, 2), 'utf8');
}

/** @returns {object|null} */
export function readLastGate(root) {
    try {
        return JSON.parse(fs.readFileSync(path.join(root, LAST_GATE_FILE), 'utf8'));
    } catch {
        return null;
    }
}
