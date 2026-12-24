export const students = [
  { id: 1, name: 'Yasmine Alaoui', code: 'REG-2026-1000', cycle: 'Préscolaire', level: 'Petite section', branch: 'Succursale Nord', subjects: 0, payment: 'Impayé', active: true, phone: '0613100411' },
  { id: 2, name: 'Adam Drissi', code: 'REG-2026-1001', cycle: 'Primaire', level: '2ème année', branch: 'Succursale Sud', subjects: 0, payment: 'N/A', active: true, phone: '0623100412' },
  { id: 3, name: 'Lina Ghazi', code: 'REG-2026-1002', cycle: 'Collège', level: '9ème (3AC)', branch: 'Succursale Centre', subjects: 4, payment: 'N/A', active: true, phone: '0633100413', chosen: ['Mathématiques', 'Physique-Chimie', 'SVT', 'Français'] },
  { id: 4, name: 'Zakaria Jaidi', code: 'REG-2026-1003', cycle: 'Lycée', level: 'Tronc commun', branch: 'Succursale Nord', subjects: 5, payment: 'N/A', active: true, phone: '0723200273', chosen: ['Mathématiques', 'Physique-Chimie', 'SVT', 'Français', 'Anglais'] },
  { id: 5, name: 'Ines Mansouri', code: 'REG-2026-1004', cycle: 'Formation', level: 'Formation Pro', branch: 'Succursale Sud', subjects: 0, payment: 'N/A', active: false, phone: '0643100414', chosen: ['Anglais'] },
  { id: 6, name: 'Mehdi Peretti', code: 'REG-2026-1005', cycle: 'Préscolaire', level: 'Grande section', branch: 'Succursale Centre', subjects: 0, payment: 'Payé', active: true, phone: '0653100415' },
]

// Motifs du pointage, dans l'ordre du centre. `id` est ce qui est enregistré
// dans student_events.event_type (ne jamais le changer), `code` l'abréviation
// du centre, `ar` le texte envoyé aux parents par WhatsApp.
export const attendanceItems = [
  { id: 'retard', code: 'R', text: 'Retard', ar: 'التأخر' },
  { id: 'exercice', code: 'E', text: 'Exercices non faits', ar: 'عدم إنجاز التمارين' },
  { id: 'livre', code: 'L', text: 'Livre non apporté', ar: 'عدم إحضار الكتاب' },
  { id: 'cahier', code: 'C', text: 'Cahier non apporté', ar: 'عدم إحضار الدفتر' },
  { id: 'betise', code: 'B', text: 'Bêtise / Chahut', ar: 'الشغب' },
  { id: 'absence', code: 'A', text: 'Absence', ar: 'الغياب' },
  { id: 'telephone', code: 'Te', text: 'Utilisation du téléphone', ar: 'استعمال الهاتف' },
  { id: 'blouse', code: 'Ta', text: 'Blouse (tablier)', ar: 'الوزرة' },
  { id: 'recitation', code: 'Ri', text: 'Leçon non apprise (récitation)', ar: 'عدم الحفظ' },
  { id: 'outils', code: 'O', text: 'Outils non apportés', ar: 'عدم إحضار الأدوات' },
]

export const subjects = ['Mathématiques', 'Physique-Chimie', 'SVT', 'Français', 'Anglais']

export const levelsByCycle = {
  'Préscolaire': ['Petite section', 'Moyenne section', 'Grande section'],
  Primaire: ['1ère année', '2ème année', '3ème année', '4ème année', '5ème année', '6ème année'],
  Collège: ['7ème (1AC)', '8ème (2AC)', '9ème (3AC)'],
  Formation: ['Formation Pro', 'Informatique', 'Langues'],
  Lycée: ['Tronc commun', '1ère Bac', '2ème Bac']
}

export const branchesByLevel = {
  'Tronc commun': ['Sciences', 'Lettres', 'Technique'],
  '1ère Bac': ['Sciences Mathématiques', 'Sciences Physiques', 'Sciences SVT', 'Sciences Économiques'],
  '2ème Bac': ['Sciences Mathématiques', 'Sciences Physiques', 'Sciences SVT', 'Sciences Économiques']
}
