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
