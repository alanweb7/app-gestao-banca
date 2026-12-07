// Notificações (toast) e indicadores visuais compartilhados

const TAILWIND_CDN_READY = () => typeof lucide !== 'undefined';

export function showToast(title, message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');

    const styles = {
        win: 'bg-slate-900/95 border-emerald-500/40 text-emerald-100 shadow-emerald-950/50',
        loss: 'bg-slate-900/95 border-rose-500/40 text-rose-100 shadow-rose-950/50',
        warn: 'bg-slate-900/95 border-amber-500/40 text-amber-100 shadow-amber-950/50',
        info: 'bg-slate-900/95 border-indigo-500/40 text-slate-100 shadow-slate-950/50'
    };

    const icons = {
        win: '<i data-lucide="award" class="w-5 h-5 text-emerald-400 shrink-0"></i>',
        loss: '<i data-lucide="alert-octagon" class="w-5 h-5 text-rose-400 shrink-0"></i>',
        warn: '<i data-lucide="shield-alert" class="w-5 h-5 text-amber-400 shrink-0"></i>',
        info: '<i data-lucide="info" class="w-5 h-5 text-indigo-400 shrink-0"></i>'
    };

    toast.className = `pointer-events-auto border rounded-2xl p-4 shadow-2xl backdrop-blur-md flex items-start gap-3 transition-all duration-300 transform translate-y-0 ${styles[type] || styles.info}`;
    toast.innerHTML = `
        ${icons[type] || icons.info}
        <div class="flex-1 text-xs leading-relaxed">
            <p class="font-bold text-sm mb-0.5">${title}</p>
            <p class="opacity-90">${message}</p>
        </div>
    `;

    container.appendChild(toast);
    refreshIcons();

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(-10px)';
        setTimeout(() => toast.remove(), 300);
    }, 5000);
}

/** Re-renderiza os ícones Lucide (seguro se a lib ainda não carregou). */
export function refreshIcons() {
    try {
        if (TAILWIND_CDN_READY() && typeof lucide.createIcons === 'function') {
            lucide.createIcons();
        }
    } catch (e) {
        // ignora: ícones são decorativos
    }
}

/** Badge do cabeçalho indicando o estado da conexão com o banco local. */
let dbStatus = 'ok';

function paintDbBadge(text) {
    const dot = document.getElementById('db-badge-dot');
    const label = document.getElementById('db-badge-text');
    const badge = document.getElementById('db-badge');
    if (!dot || !label || !badge) return;

    const map = {
        ok: { dotClass: 'w-1.5 h-1.5 rounded-full bg-sky-400', textClass: 'text-sky-400 border-sky-500/20 bg-sky-500/10' },
        warn: { dotClass: 'w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse', textClass: 'text-amber-400 border-amber-500/25 bg-amber-500/10' },
        error: { dotClass: 'w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse', textClass: 'text-rose-400 border-rose-500/25 bg-rose-500/10' }
    };

    const cfg = map[dbStatus] || map.ok;
    dot.className = cfg.dotClass;
    badge.className = `hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${cfg.textClass}`;
    label.textContent = text;
}

export function setDbBadge(status, text) {
    dbStatus = status || 'ok';
    paintDbBadge(text);
}

/** Mantém o badge atualizado com o total de operações do banco. */
export function refreshDbBadge(count) {
    if (dbStatus === 'error') return; // mantém o aviso de API offline
    const n = Math.max(0, Number(count) || 0);
    paintDbBadge(`SQLite • ${n} ${n === 1 ? 'operação' : 'operações'}`);
}
