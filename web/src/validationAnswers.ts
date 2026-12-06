type Answers = Readonly<Record<number, string>>;
type Scheme = { id: number };

export function hasNoScheme(schemes: readonly Scheme[], answers: Answers) {
  return schemes.length > 0 && schemes.every(scheme => !answers[scheme.id] || answers[scheme.id] === 'No');
}

export function marksToSave(answers: Answers, defaultedSchemes: readonly Scheme[]) {
  const marks = { ...answers };
  for (const scheme of defaultedSchemes) {
    if (!marks[scheme.id]) marks[scheme.id] = 'No';
  }
  return Object.entries(marks).filter(([, value]) => value)
    .map(([itemId, value]) => ({ itemId: Number(itemId), value }));
}
