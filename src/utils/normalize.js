// utilidades de normalización y comparación
export function stripAccents(str='') {
  return str.normalize('NFD').replace(/\p{Diacritic}+/gu, '');
}

export function norm(s='') {
  return stripAccents(String(s).toLowerCase().trim())
    .replace(/\s+/g, ' ')
    .replace(/[.,]/g, '')
    .replace(/\b(estados unidos mexicanos|mexico|méxico)\b/g, 'mexico')
    .replace(/\b(cd mx|cdmx|ciudad de mexico|ciudad de méxico|mexico city)\b/g, 'ciudad de mexico');
}

export function same(a, b) {
  if (!a || !b) return false;
  const na = norm(a), nb = norm(b);
  return na === nb || (na.includes(nb) || nb.includes(na));
}
