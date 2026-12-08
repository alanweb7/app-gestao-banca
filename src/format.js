// Formatação monetária em BRL (pt-BR)
export function formatBRL(value) {
    const num = Number(value) || 0;
    return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function formatSignedBRL(value) {
    const num = Number(value) || 0;
    const prefix = num > 0 ? '+' : '';
    return prefix + formatBRL(num);
}

/** Rótulos dos modos de gestão (auditabilidade do histórico). */
export const MODE_LABELS = {
    masaniello: 'Masaniello 2/5',
    soros1: 'Soros Nível 1',
    proportional: 'Proporcional'
};

/** Contexto auditável da operação: ativo · timeframe · setup · modo. */
export function formatOpContext(op) {
    const parts = [
        op.asset,
        op.timeframe,
        op.setup,
        MODE_LABELS[op.mode] || (op.mode ? String(op.mode) : '')
    ].filter(Boolean);
    return parts.join(' · ');
}
