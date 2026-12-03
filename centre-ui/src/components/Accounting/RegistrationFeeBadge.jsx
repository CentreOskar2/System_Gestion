// État des frais d'inscription d'un élève dans les tableaux de paiement :
// « Payé », « Reste X DH » (avance versée), « Impayé », « Exonéré » ou
// « Remboursé ». Le badge ouvre toujours la fenêtre des frais : encaisser,
// changer le montant, corriger un versement, exonérer ou rembourser.
const money = (value) => `${Number(value || 0).toLocaleString('fr-FR')} DH`

export default function RegistrationFeeBadge({ fee, onOpen }) {
  const status = fee?.status || 'unpaid'
  const { label, title } = {
    paid: { label: 'Payé', title: 'Payé — modifier, corriger ou rembourser' },
    partial: {
      label: `Reste ${money(fee?.remaining)}`,
      title: `Avance de ${money(fee?.paidTotal)} versée — encaisser le reste`,
    },
    exempt: {
      label: 'Exonéré',
      title: `Exonéré${fee?.exempt_reason ? ` : ${fee.exempt_reason}` : ''}`,
    },
    refunded: {
      label: 'Remboursé',
      title: `Remboursé : ${money(fee?.refundedTotal)}`,
    },
    unpaid: { label: 'Impayé', title: "Valider le paiement des frais d'inscription" },
  }[status] || { label: 'Impayé', title: "Valider le paiement des frais d'inscription" }

  return (
    <button type="button" className={`registration-badge ${status}`} onClick={onOpen} title={title}>
      {label}
    </button>
  )
}
