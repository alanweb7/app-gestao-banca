// Entrypoint do painel (Vite): carrega o estado do SQLite local e conecta os eventos
import { state, loadState, saveState, DEFAULT_STATE } from './state.js';
import { api } from './api.js';
import { showToast, setDbBadge, refreshIcons } from './ui.js';
import { renderAll, updateStakePreview } from './render.js';
import {
    registerOperation,
    startNextCycle,
    undoLastOperation,
    resetSession,
    applyPhaseCapital,
    syncToProjection,
    setProjectionMode,
    acknowledgeDailyStop
} from './actions.js';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Eventos estáticos
// ---------------------------------------------------------------------------

function bindStaticEvents() {
    // ---- Operação rápida: WIN / LOSS ----
    $('btn-win').addEventListener('click', () => registerOperation('WIN'));
    $('btn-loss').addEventListener('click', () => registerOperation('LOSS'));

    // ---- Sugestão da projeção ----
    $('btn-use-suggestion').addEventListener('click', syncToProjection);
    $('btn-apply-projection-hero').addEventListener('click', syncToProjection);

    document.querySelectorAll('.proj-mode-btn').forEach(btn => {
        btn.addEventListener('click', () => setProjectionMode(btn.getAttribute('data-mode')));
    });

    // ---- Inputs ----
    $('input-stake').addEventListener('input', (e) => {
        state.manualStakeOverride = parseFloat(e.target.value) || 0;
        updateStakePreview();
    });

    $('input-payout').addEventListener('input', () => {
        renderAll(state.manualStakeOverride === null);
    });

    // ---- Ciclo / desfazer / stop diário ----
    $('btn-start-fresh-cycle').addEventListener('click', (e) => {
        const mode = e.currentTarget.dataset.lockMode || 'ciclo';
        if (mode === 'diario') acknowledgeDailyStop();
        else startNextCycle(true);
    });
    $('btn-undo').addEventListener('click', undoLastOperation);

    // ---- Modal de reset ----
    const confirmModal = $('confirm-modal');
    const openConfirm = () => {
        confirmModal.classList.remove('hidden');
        confirmModal.classList.add('flex');
    };
    const closeConfirm = () => {
        confirmModal.classList.add('hidden');
        confirmModal.classList.remove('flex');
    };

    $('btn-reset').addEventListener('click', openConfirm);
    $('modal-cancel').addEventListener('click', closeConfirm);
    $('modal-confirm').addEventListener('click', () => {
        closeConfirm();
        resetSession();
    });

    // ---- Modal de parâmetros ----
    const settingsModal = $('settings-modal');
    const closeSettings = () => {
        settingsModal.classList.add('hidden');
        settingsModal.classList.remove('flex');
    };

    $('btn-open-settings').addEventListener('click', () => {
        $('cfg-initial-bank').value = state.initialBank;
        $('cfg-target-bank').value = state.targetBank;
        $('cfg-cycle-capital').value = state.cycleCapital;
        $('cfg-default-payout').value = state.defaultPayout;
        $('cfg-daily-stop').value = state.dailyStopLimit || DEFAULT_STATE.dailyStopLimit;
        settingsModal.classList.remove('hidden');
        settingsModal.classList.add('flex');
    });

    $('close-settings').addEventListener('click', closeSettings);
    $('cancel-settings').addEventListener('click', closeSettings);

    $('settings-form').addEventListener('submit', async (e) => {
        e.preventDefault();

        state.initialBank = Math.max(1, parseFloat($('cfg-initial-bank').value) || 255);
        state.targetBank = Math.max(state.initialBank + 1, parseFloat($('cfg-target-bank').value) || 500);
        state.cycleCapital = Math.max(1, parseFloat($('cfg-cycle-capital').value) || 25);
        state.defaultPayout = Math.max(1, Math.min(100, parseFloat($('cfg-default-payout').value) || 85));
        state.dailyStopLimit = Math.max(1, Math.min(10, Math.trunc(parseFloat($('cfg-daily-stop').value) || DEFAULT_STATE.dailyStopLimit)));

        $('input-payout').value = state.defaultPayout;
        state.manualStakeOverride = null;

        await saveState();
        closeSettings();
        renderAll(true);
        showToast('Parâmetros Atualizados', 'Banca, meta e ciclo Masaniello salvos no banco SQLite local.', 'info');
    });

    // ---- Exportações (banco local) ----
    $('btn-backup').addEventListener('click', () => {
        window.location.href = api.backupUrl();
        showToast('Backup Iniciado', 'Download do JSON completo do banco local solicitado.', 'info');
    });

    $('btn-export-csv').addEventListener('click', () => {
        window.location.href = api.csvUrl();
        showToast('Exportação CSV', 'Download do histórico de operações solicitado.', 'info');
    });
}

// ---------------------------------------------------------------------------
// Eventos delegados (botões gerados dinamicamente via render)
// ---------------------------------------------------------------------------

function bindDynamicEvents() {
    document.addEventListener('click', (e) => {
        const el = e.target.closest('[data-action]');
        if (!el) return;

        const action = el.getAttribute('data-action');

        if (action === 'new-cycle') {
            startNextCycle(true);
        } else if (action === 'ack-daily-stop') {
            acknowledgeDailyStop();
        } else if (action === 'apply-phase-cap') {
            const cap = parseFloat(el.getAttribute('data-cap'));
            if (Number.isFinite(cap)) applyPhaseCapital(cap);
        }
    });
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function init() {
    bindStaticEvents();
    bindDynamicEvents();

    try {
        const meta = await loadState();
        const total = meta && meta.stats ? meta.stats.total : state.history.length;
        setDbBadge('ok', `SQLite • ${total} ${total === 1 ? 'operação' : 'operações'}`);
    } catch (err) {
        console.error('Falha ao carregar o banco local:', err);
        setDbBadge('error', 'API offline');
        showToast(
            'Banco Local Indisponível',
            `Não foi possível ler o SQLite (${err.message}). O painel iniciou com os valores padrão — verifique se a API está rodando em :3180.`,
            'warn'
        );
    }

    // Payout padrão vindo do banco (ou do estado padrão)
    const payoutInput = $('input-payout');
    if (payoutInput && !payoutInput.value) payoutInput.value = state.defaultPayout || DEFAULT_STATE.defaultPayout;

    renderAll(true);
    refreshIcons();
}

init();
