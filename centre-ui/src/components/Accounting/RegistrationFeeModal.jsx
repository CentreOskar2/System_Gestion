import { useState } from 'react'
import { initials } from '../Students/utils/studentHelpers'
import { formatFrenchDate, accountingDayBucket } from './monthUtils'
import {
  deleteRegistrationFeePayment,
  deleteRegistrationFeeRefund,
  refundRegistrationFee,
  setRegistrationFeeAmount,
  setRegistrationFeeExempt,
  updateRegistrationFeePayment,
} from './registrationFeesApi'
import './RegistrationFeeModal.css'

const money = (value) => `${Number(value || 0).toLocaleString('fr-FR')} DH`
const dayOf = (value) => (value ? formatFrenchDate(accountingDayBucket(value)) : '—')

// Frais d'inscription d'un élève pour l'année, partagé par les pages Frais de
// scolarité et Frais de formation. La secrétaire (comme l'admin) peut :
//   - encaisser tout le reste, ou seulement une avance ;
//   - changer le montant dû à tout moment (ex. 50 DH au lieu de 100 DH) ;
//   - corriger ou annuler un versement saisi par erreur ;
//   - exonérer l'élève (raison obligatoire) ;
//   - le rembourser, en tout ou en partie (commentaire obligatoire) : la somme
//     sort de la caisse du jour du remboursement.
// `fee` est la ligne de l'année (withPaymentSummary) ou null si rien n'existe.
// onSubmit({ dueAmount, paidAmount }) : encaissement (géré par la page, qui
// imprime le reçu) ; onUpdated(fee) : la ligne après une autre action.
export default function RegistrationFeeModal({
  name,
  code,
  studentId,
  userId = null,
  schoolYear,
  fee,
  defaultAmount,
  note,
  error,
  saving,
  onClose,
  onSubmit,
  onUpdated,
}) {
  const savedAmount = fee ? fee.amount : Number(defaultAmount || 0)
  const alreadyPaid = fee?.paidTotal || 0
  const netPaid = fee?.netPaid ?? alreadyPaid
  const status = fee?.status || 'unpaid'
  const closed = status === 'exempt' || status === 'refunded'

  const [dueInput, setDueInput] = useState(String(savedAmount))
  // Le montant enregistré change (action ci-dessous) : la case le suit.
  const [syncedAmount, setSyncedAmount] = useState(savedAmount)
  if (syncedAmount !== savedAmount) {
    setSyncedAmount(savedAmount)
    setDueInput(String(savedAmount))
  }
  const [mode, setMode] = useState('full')
  const [advanceInput, setAdvanceInput] = useState('')
  const [panel, setPanel] = useState(null) // 'exempt' | 'refund' | null
  const [exemptReason, setExemptReason] = useState('')
  const [refundInput, setRefundInput] = useState('')
  const [refundComment, setRefundComment] = useState('')
  const [editingPayment, setEditingPayment] = useState(null) // { id, value }
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')

  const working = saving || busy
  const todayKey = accountingDayBucket(new Date())

  const due = Number(dueInput)
  const dueValid = dueInput.trim() !== '' && Number.isFinite(due) && due >= netPaid
  const amountChanged = dueValid && due !== savedAmount
  const remaining = dueValid ? Math.max(0, due - alreadyPaid) : 0
  const advance = Number(advanceInput)
  const advanceValid = advanceInput.trim() !== '' && Number.isFinite(advance) && advance > 0 && advance <= remaining
  const paidNow = mode === 'full' ? remaining : advanceValid ? advance : 0

  let problem = ''
  if (!closed) {
    if (!dueValid) {
      problem = netPaid > 0
        ? `Le montant ne peut pas être inférieur à ce qui est déjà payé (${money(netPaid)}) : remboursez plutôt la différence.`
        : 'Saisissez un montant valide.'
    } else if (mode === 'advance' && advanceInput.trim() !== '' && !advanceValid) {
      problem = `L'avance doit être comprise entre 1 et ${money(remaining)}.`
    }
  }
  const canPay = !working && !problem && !closed && paidNow > 0

  // Action sur les frais : la ligne à jour remonte à la page.
  const run = async (action) => {
    setBusy(true)
    setActionError('')
    try {
      const next = await action()
      onUpdated?.(next)
      return true
    } catch (err) {
      console.error(err)
      setActionError(err.message)
      return false
    } finally {
      setBusy(false)
    }
  }

  const submit = async (event) => {
    event.preventDefault()
    if (!canPay) return
    // Montant changé sur un élève déjà soldé : il est enregistré d'abord, pour
    // que le reste à payer existe avant l'encaissement.
    if (amountChanged) {
      const ok = await run(() => setRegistrationFeeAmount({ studentId, schoolYear, amount: due, defaultAmount }))
      if (!ok) return
    }
    onSubmit({ dueAmount: due, paidAmount: paidNow })
  }

  const saveAmount = () =>
    run(() => setRegistrationFeeAmount({ studentId, schoolYear, amount: due, defaultAmount }))

  // Corriger un versement d'un jour passé change la caisse de ce jour-là.
  const confirmPastDay = (paidAt, message) => {
    const day = accountingDayBucket(paidAt)
    const warning = day && day !== todayKey ? `\n\nAttention : la caisse du ${formatFrenchDate(day)} sera modifiée.` : ''
    return window.confirm(message + warning)
  }

  const savePaymentEdit = async (payment) => {
    const value = Number(editingPayment?.value)
    if (!Number.isFinite(value) || value <= 0) {
      setActionError('Le montant du versement est invalide.')
      return
    }
    if (value === payment.amount) {
      setEditingPayment(null)
      return
    }
    if (!confirmPastDay(payment.paid_at, `Corriger le versement du ${dayOf(payment.paid_at)} : ${money(payment.amount)} → ${money(value)} ?`)) return
    const ok = await run(() => updateRegistrationFeePayment({ studentId, schoolYear, paymentId: payment.id, amount: value }))
    if (ok) setEditingPayment(null)
  }

  const removePayment = (payment) => {
    if (!confirmPastDay(payment.paid_at, `Annuler le versement de ${money(payment.amount)} du ${dayOf(payment.paid_at)} ?`)) return
    run(() => deleteRegistrationFeePayment({ studentId, schoolYear, paymentId: payment.id }))
  }

  const removeRefund = (refund) => {
    if (!confirmPastDay(refund.refunded_at, `Annuler le remboursement de ${money(refund.amount)} du ${dayOf(refund.refunded_at)} ?`)) return
    run(() => deleteRegistrationFeeRefund({ studentId, schoolYear, refundId: refund.id }))
  }

  const confirmExempt = async () => {
    const ok = await run(() =>
      setRegistrationFeeExempt({ studentId, schoolYear, exempt: true, reason: exemptReason, userId, defaultAmount })
    )
    if (ok) {
      setPanel(null)
      setExemptReason('')
    }
  }

  const cancelExempt = () => {
    if (!window.confirm(`Annuler l'exonération de ${name} ? Ses frais d'inscription redeviendront dus.`)) return
    run(() => setRegistrationFeeExempt({ studentId, schoolYear, exempt: false, userId, defaultAmount }))
  }

  const refundAmount = refundInput.trim() === '' ? netPaid : Number(refundInput)
  const refundValid = Number.isFinite(refundAmount) && refundAmount > 0 && refundAmount <= netPaid
  const confirmRefund = async () => {
    if (!refundValid) {
      setActionError(`Le remboursement doit être compris entre 1 et ${money(netPaid)}.`)
      return
    }
    if (!refundComment.trim()) {
      setActionError('Le commentaire est obligatoire pour un remboursement.')
      return
    }
    if (!window.confirm(`Rembourser ${money(refundAmount)} à ${name} ? La somme sera retirée de la caisse d'aujourd'hui.`)) return
    const ok = await run(() =>
      refundRegistrationFee({ studentId, schoolYear, amount: refundAmount, comment: refundComment, userId })
    )
    if (ok) {
      setPanel(null)
      setRefundInput('')
      setRefundComment('')
    }
  }

  return (
    <div className="fee-overlay" onMouseDown={() => !working && onClose()}>
      <form className="payment-modal registration-fee-modal" onMouseDown={(e) => e.stopPropagation()} onSubmit={submit}>
        <button type="button" className="modal-close" onClick={onClose} disabled={working} aria-label="Fermer">×</button>
        <h2>Frais d'inscription — {schoolYear}</h2>
        <div className="payment-person">
          <i>{initials(name)}</i>
          <span><b>{name}</b><small>{code}</small></span>
        </div>

        {status === 'exempt' && (
          <div className="registration-fee-state exempt">
            <b>Exonéré des frais d'inscription</b>
            {fee?.exempt_reason && <span>Raison : {fee.exempt_reason}</span>}
            {fee?.exempted_at && <span>Depuis le {dayOf(fee.exempted_at)}</span>}
            <button type="button" onClick={cancelExempt} disabled={working}>Annuler l'exonération</button>
          </div>
        )}

        {status === 'refunded' && (
          <div className="registration-fee-state refunded">
            <b>Remboursé : {money(fee.refundedTotal)}</b>
            <span>
              Payé {money(alreadyPaid)}
              {netPaid > 0 ? ` — le centre garde ${money(netPaid)}` : ''}. Plus rien n'est dû.
            </span>
          </div>
        )}

        {!closed && (
          <label className="registration-fee-field">
            Montant des frais d'inscription
            <span className="registration-fee-input">
              <input
                type="number"
                min={netPaid}
                step="1"
                inputMode="numeric"
                value={dueInput}
                onChange={(e) => setDueInput(e.target.value)}
                disabled={working}
              />
              <em>DH</em>
              {amountChanged && (
                <button type="button" className="registration-fee-secondary" onClick={saveAmount} disabled={working}>
                  Enregistrer le montant
                </button>
              )}
            </span>
            <small>Modifiable à tout moment : par défaut {money(defaultAmount)}.</small>
          </label>
        )}

        {fee?.payments?.length > 0 && (
          <div className="registration-fee-history">
            <b>Déjà payé : {money(alreadyPaid)}</b>
            {fee.payments.map((payment) => (
              <span key={payment.id} className="registration-fee-line">
                {editingPayment?.id === payment.id ? (
                  <>
                    <span>{dayOf(payment.paid_at)} —</span>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={editingPayment.value}
                      onChange={(e) => setEditingPayment({ id: payment.id, value: e.target.value })}
                      disabled={working}
                      autoFocus
                    />
                    <button type="button" onClick={() => savePaymentEdit(payment)} disabled={working}>OK</button>
                    <button type="button" onClick={() => setEditingPayment(null)} disabled={working}>Annuler</button>
                  </>
                ) : (
                  <>
                    <span>{dayOf(payment.paid_at)} — {money(payment.amount)}</span>
                    <button
                      type="button"
                      title="Corriger ce versement"
                      onClick={() => setEditingPayment({ id: payment.id, value: String(payment.amount) })}
                      disabled={working}
                    >
                      ✎
                    </button>
                    <button type="button" title="Annuler ce versement" onClick={() => removePayment(payment)} disabled={working}>
                      🗑
                    </button>
                  </>
                )}
              </span>
            ))}
          </div>
        )}

        {fee?.refunds?.length > 0 && (
          <div className="registration-fee-history refunds">
            <b>Remboursé : {money(fee.refundedTotal)}</b>
            {fee.refunds.map((refund) => (
              <span key={refund.id} className="registration-fee-line">
                <span>
                  {dayOf(refund.refunded_at)} — {money(refund.amount)}
                  {refund.comment && <small> · {refund.comment}</small>}
                </span>
                <button type="button" title="Annuler ce remboursement" onClick={() => removeRefund(refund)} disabled={working}>
                  🗑
                </button>
              </span>
            ))}
          </div>
        )}

        {!closed && (
          <>
            <div className="payment-amount">
              <span>Reste à payer</span>
              <strong>{money(remaining)}</strong>
            </div>

            {remaining > 0 && (
              <fieldset className="registration-fee-modes" disabled={working}>
                <label className={mode === 'full' ? 'active' : ''}>
                  <input type="radio" name="registration-fee-mode" checked={mode === 'full'} onChange={() => setMode('full')} />
                  <span><b>Tout payer</b><small>Encaisser {money(remaining)} maintenant</small></span>
                </label>
                <label className={mode === 'advance' ? 'active' : ''}>
                  <input type="radio" name="registration-fee-mode" checked={mode === 'advance'} onChange={() => setMode('advance')} />
                  <span><b>Payer une avance</b><small>Le reste sera payé plus tard</small></span>
                </label>
              </fieldset>
            )}

            {mode === 'advance' && remaining > 0 && (
              <label className="registration-fee-field">
                Montant payé aujourd'hui
                <span className="registration-fee-input">
                  <input
                    type="number"
                    min="1"
                    max={remaining}
                    step="1"
                    inputMode="numeric"
                    value={advanceInput}
                    onChange={(e) => setAdvanceInput(e.target.value)}
                    disabled={working}
                    autoFocus
                  />
                  <em>DH</em>
                </span>
                {advanceValid && <small>Restera à payer : {money(remaining - advance)}</small>}
              </label>
            )}
          </>
        )}

        {note && <p className="registration-fee-note">{note}</p>}
        {(problem || actionError || error) && (
          <p className="registration-fee-problem">{actionError || problem || error}</p>
        )}

        {!closed && remaining > 0 && (
          <button type="submit" className="validate-button" disabled={!canPay}>
            {saving ? 'Enregistrement...' : paidNow > 0 ? `Valider le paiement de ${money(paidNow)}` : 'Valider le paiement'}
          </button>
        )}

        {panel === 'exempt' && (
          <div className="registration-fee-panel">
            <b>Exonérer {name} des frais d'inscription {schoolYear}</b>
            <textarea
              placeholder="Raison (obligatoire) : ex. enfant du personnel, frère inscrit..."
              value={exemptReason}
              onChange={(e) => setExemptReason(e.target.value)}
              disabled={working}
              autoFocus
            />
            <div>
              <button type="button" onClick={() => setPanel(null)} disabled={working}>Annuler</button>
              <button type="button" className="primary" onClick={confirmExempt} disabled={working || !exemptReason.trim()}>
                Confirmer l'exonération
              </button>
            </div>
          </div>
        )}

        {panel === 'refund' && (
          <div className="registration-fee-panel refund">
            <b>Rembourser {name}</b>
            <label>
              Montant remboursé (payé : {money(netPaid)})
              <span className="registration-fee-input">
                <input
                  type="number"
                  min="1"
                  max={netPaid}
                  step="1"
                  inputMode="numeric"
                  placeholder={String(netPaid)}
                  value={refundInput}
                  onChange={(e) => setRefundInput(e.target.value)}
                  disabled={working}
                />
                <em>DH</em>
              </span>
            </label>
            <textarea
              placeholder="Commentaire (obligatoire) : ex. l'élève a quitté le centre le..."
              value={refundComment}
              onChange={(e) => setRefundComment(e.target.value)}
              disabled={working}
            />
            <small>
              La somme est retirée de la caisse d'aujourd'hui. Elle apparaît aussi dans les Charges, comme
              historique (elle n'y est pas comptée une deuxième fois).
            </small>
            <div>
              <button type="button" onClick={() => setPanel(null)} disabled={working}>Annuler</button>
              <button
                type="button"
                className="primary danger"
                onClick={confirmRefund}
                disabled={working || !refundValid || !refundComment.trim()}
              >
                Rembourser {refundValid ? money(refundAmount) : ''}
              </button>
            </div>
          </div>
        )}

        {panel === null && (
          <div className="registration-fee-actions">
            {!closed && netPaid === 0 && (
              <button type="button" onClick={() => { setActionError(''); setPanel('exempt') }} disabled={working}>
                Exonérer cet élève
              </button>
            )}
            {netPaid > 0 && (
              <button type="button" className="danger" onClick={() => { setActionError(''); setPanel('refund') }} disabled={working}>
                Rembourser
              </button>
            )}
          </div>
        )}
      </form>
    </div>
  )
}
