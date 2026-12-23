import { useEffect, useMemo, useState } from 'react'
import Header from '../shared/Header'
import Icon from '../Icon'
import { supabase } from '../../supabaseClient'
import Toggle from './ui/Toggle'
import { normalizePhoneInput, phoneValidationMessage } from '../../utils/validators'
import { formationRateKey } from '../Accounting/salaryUtils'
import { accountingDayBucket } from '../Accounting/monthUtils'

const toForm = (teacher) =>
  teacher
    ? {
        id: teacher.id,
        first_name: teacher.firstName || '',
        last_name: teacher.lastName || '',
        cin: teacher.cin || '',
        phone: teacher.phone || '',
        address: teacher.address || '',
        hire_date: teacher.hiredAt || '',
        departure_date: teacher.departureDate || '',
        photo_url: teacher.photoUrl || '',
        active: teacher.active,
        cycles: teacher.cycle_ids || [],
        levels: teacher.level_ids || [],
        levelSubjects: teacher.level_subjects || {},
        groups: teacher.groups || (teacher.group_assignments || []).map((a) => a.group_id),
        remuneration_type: teacher.paymentType || 'fixe',
        fixed_salary: teacher.fixed_salary ?? teacher.remuneration_amount ?? teacher.salary ?? '',
        cycle_rates: teacher.cycle_rates || teacher.rates || {},
        photoFile: null,
      }
    : {
        first_name: '',
        last_name: '',
        cin: '',
        phone: '',
        address: '',
        hire_date: '',
        departure_date: '',
        photo_url: '',
        active: true,
        cycles: [],
        levels: [],
        levelSubjects: {},
        groups: [],
        remuneration_type: 'fixe',
        fixed_salary: '',
        cycle_rates: {},
        photoFile: null,
      }

function Toast({ notice }) {
  if (!notice) return null
  return (
    <div className={`teacher-toast is-${notice.type}`} role="status">
      <span>{notice.type === 'success' ? '✓' : '✕'}</span>
      {notice.text}
    </div>
  )
}

export default function TeacherForm({ teacher, onClose, onSave }) {
  const [form, setForm] = useState(() => toForm(teacher))
  const [cycles, setCycles] = useState([])
  const [levels, setLevels] = useState([])
  const [subjects, setSubjects] = useState([])
  const [availableGroups, setAvailableGroups] = useState([])
  const [groupsLoading, setGroupsLoading] = useState(false)
  // Groupes de formation (English, Français…) : ni niveau scolaire ni matière,
  // la liste « Groupes » ne peut donc pas les proposer. Ils ont leur section.
  const [formationGroups, setFormationGroups] = useState([])
  const [formationStatus, setFormationStatus] = useState('loading')
  const [loadingOptions, setLoadingOptions] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState(null)
  const [phoneError, setPhoneError] = useState('')

  const cycleName = useMemo(() => {
    const map = {}
    for (const cycle of cycles) map[cycle.id] = cycle.name
    return map
  }, [cycles])

  useEffect(() => {
    let cancelled = false
    async function load() {
      const [cyclesRes, levelsRes, subjectsRes] = await Promise.all([
        supabase.from('cycles').select('id, name, has_fixed_price').order('name'),
        supabase.from('levels').select('id, name, cycle_id').order('name'),
        supabase.from('subjects').select('id, name').order('name'),
      ])
      if (cancelled) return
      if (cyclesRes.data) setCycles(cyclesRes.data)
      if (levelsRes.data) setLevels(levelsRes.data)
      if (subjectsRes.data) setSubjects(subjectsRes.data)
      setLoadingOptions(false)
    }
    load()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    async function load() {
      const [groupsRes, levelsRes, formationsRes] = await Promise.all([
        supabase.from('groups').select('id, name, formation_level_id').not('formation_level_id', 'is', null).eq('status', 'active').order('name'),
        supabase.from('formation_levels').select('id, name, formation_id, position'),
        supabase.from('formations').select('id, name').order('name'),
      ])
      if (cancelled) return
      const failed = [groupsRes, levelsRes, formationsRes].find((res) => res.error)
      if (failed) {
        console.error(failed.error)
        setFormationStatus('error')
        return
      }
      const levelById = Object.fromEntries((levelsRes.data || []).map((level) => [level.id, level]))
      const formationById = Object.fromEntries((formationsRes.data || []).map((formation) => [formation.id, formation]))
      const groupIds = (groupsRes.data || []).map((group) => group.id)
      const countsByGroup = {}
      if (groupIds.length > 0) {
        const { data: rows } = await supabase.from('group_students').select('group_id').in('group_id', groupIds)
        for (const row of rows || []) countsByGroup[row.group_id] = (countsByGroup[row.group_id] || 0) + 1
      }
      if (cancelled) return
      setFormationGroups(
        (groupsRes.data || []).map((group) => {
          const level = levelById[group.formation_level_id]
          return {
            ...group,
            levelName: level?.name || '',
            levelPosition: level?.position ?? 0,
            formationId: level?.formation_id || '',
            formationName: formationById[level?.formation_id]?.name || 'Formation',
            studentsCount: countsByGroup[group.id] || 0,
          }
        })
      )
      setFormationStatus('ready')
    }
    load()
    return () => { cancelled = true }
  }, [])

  const formationGroupIds = useMemo(() => new Set(formationGroups.map((group) => group.id)), [formationGroups])
  // Une carte par formation, ses groupes du niveau le plus simple au plus avancé.
  const formationsWithGroups = useMemo(() => {
    const byFormation = new Map()
    for (const group of formationGroups) {
      if (!byFormation.has(group.formationId)) {
        byFormation.set(group.formationId, { id: group.formationId, name: group.formationName, groups: [] })
      }
      byFormation.get(group.formationId).groups.push(group)
    }
    const formations = [...byFormation.values()]
    for (const formation of formations) {
      formation.groups.sort((a, b) => a.levelPosition - b.levelPosition || a.name.localeCompare(b.name, 'fr'))
    }
    return formations.sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  }, [formationGroups])
  // Formations où le professeur a au moins un groupe : chacune a son taux.
  const selectedFormations = formationsWithGroups.filter((formation) =>
    formation.groups.some((group) => form.groups.includes(group.id))
  )

  const set = (field, value) => setForm((current) => ({ ...current, [field]: value }))

  const setPhone = (value) => {
    const nextValue = normalizePhoneInput(value)
    set('phone', nextValue)
    if (phoneError) setPhoneError(phoneValidationMessage(nextValue))
  }

  const validatePhone = () => {
    const message = phoneValidationMessage(form.phone)
    setPhoneError(message)
    return !message
  }

  const toggle = (field, value) =>
    setForm((current) => {
      const list = current[field] || []
      return {
        ...current,
        [field]: list.includes(value) ? list.filter((item) => item !== value) : [...list, value],
      }
    })

  // Décocher un niveau retire aussi ses matières cochées : les garder
  // invisibles mais encore enregistrées reproduirait le bug d'origine
  // (une matière qui traîne, détachée de tout niveau affiché).
  const toggleLevel = (levelId) =>
    setForm((current) => {
      const list = current.levels || []
      const isRemoving = list.includes(levelId)
      const nextLevelSubjects = { ...current.levelSubjects }
      if (isRemoving) delete nextLevelSubjects[levelId]
      return {
        ...current,
        levels: isRemoving ? list.filter((item) => item !== levelId) : [...list, levelId],
        levelSubjects: nextLevelSubjects,
      }
    })

  const toggleLevelSubject = (levelId, subjectId) =>
    setForm((current) => {
      const currentList = current.levelSubjects?.[levelId] || []
      const nextList = currentList.includes(subjectId)
        ? currentList.filter((id) => id !== subjectId)
        : [...currentList, subjectId]
      return { ...current, levelSubjects: { ...current.levelSubjects, [levelId]: nextList } }
    })

  const setRate = (cycleId, value) =>
    set('cycle_rates', { ...form.cycle_rates, [cycleId]: value })

  const levelsByCycle = useMemo(() => {
    const grouped = {}
    for (const level of levels) {
      if (!form.cycles.includes(level.cycle_id)) continue
      const cycle = cycleName[level.cycle_id] || 'Autres'
      if (!grouped[cycle]) grouped[cycle] = []
      grouped[cycle].push(level)
    }
    return grouped
  }, [levels, cycleName, form.cycles])

  // Préscolaire et primaire : le professeur enseigne tout le niveau, il n'y a
  // donc pas de matière à cocher — l'affectation s'arrête au groupe.
  const packageCycleIds = useMemo(
    () => new Set(cycles.filter((cycle) => cycle.has_fixed_price).map((cycle) => cycle.id)),
    [cycles]
  )
  const teachesSubjectCycles = form.cycles.some((cycleId) => !packageCycleIds.has(cycleId))

  // Niveaux sélectionnés qui ont réellement des matières à cocher (tous
  // sauf ceux d'un cycle au forfait) — c'est par eux que "Matières
  // enseignées" se décline, un bloc par niveau.
  const subjectLevels = useMemo(
    () => levels.filter((level) => form.levels.includes(level.id) && !packageCycleIds.has(level.cycle_id)),
    [levels, form.levels, packageCycleIds]
  )

  // Niveaux au forfait sélectionnés (jamais de matière à cocher) et niveaux
  // "à matières" pour lesquels au moins une matière a été cochée — ce sont
  // les deux seuls cas où l'écran a de quoi proposer des groupes.
  const packageLevelIds = useMemo(
    () => form.levels.filter((levelId) => packageCycleIds.has(levels.find((l) => l.id === levelId)?.cycle_id)),
    [form.levels, levels, packageCycleIds]
  )
  const levelsWithSubjects = useMemo(
    () => Object.entries(form.levelSubjects || {}).filter(([, ids]) => (ids || []).length > 0),
    [form.levelSubjects]
  )

  const canFetchGroups =
    form.cycles.length > 0 &&
    form.levels.length > 0 &&
    (packageLevelIds.length > 0 || levelsWithSubjects.length > 0)

  useEffect(() => {
    let cancelled = false
    async function load() {
      if (!canFetchGroups) return
      setGroupsLoading(true)
      // Un groupe n'est proposé que pour une vraie paire (niveau, matière)
      // du professeur — jamais pour une matière qu'il enseigne à un AUTRE
      // niveau que celui du groupe. `subject_id.is.null` reste inclus pour
      // le niveau concerné : un groupe multi-matières (ex. "2 BAC ECO")
      // doit apparaître dès qu'une seule matière du niveau y correspond.
      const orParts = []
      for (const levelId of packageLevelIds) {
        orParts.push(`and(level_id.eq.${levelId},subject_id.is.null)`)
      }
      for (const [levelId, subjectIds] of levelsWithSubjects) {
        orParts.push(`and(level_id.eq.${levelId},subject_id.is.null)`)
        for (const subjectId of subjectIds) {
          orParts.push(`and(level_id.eq.${levelId},subject_id.eq.${subjectId})`)
        }
      }
      if (orParts.length === 0) {
        setAvailableGroups([])
        setGroupsLoading(false)
        return
      }
      const query = supabase
        .from('groups')
        .select('id, name, subject_id, level_id, capacity, status, levels(name, cycles(name))')
        .eq('status', 'active')
        .or(orParts.join(','))
      const { data, error } = await query
      if (cancelled) return
      if (error) {
        console.error(error)
        setAvailableGroups([])
        setGroupsLoading(false)
        return
      }
      const groupIds = (data || []).map((group) => group.id)
      const countsByGroup = {}
      if (groupIds.length > 0) {
        const { data: rows } = await supabase.from('group_students').select('group_id').in('group_id', groupIds)
        for (const row of rows || []) {
          countsByGroup[row.group_id] = (countsByGroup[row.group_id] || 0) + 1
        }
      }
      if (cancelled) return
      setAvailableGroups(
        (data || []).map((group) => ({
          ...group,
          studentsCount: countsByGroup[group.id] || 0,
        }))
      )
      setGroupsLoading(false)

      // Décocher un niveau retire ses groupes de la liste affichée, mais ils
      // restaient cochés dans le formulaire : invisibles à l'écran, et pourtant
      // réenregistrés à la validation. Le professeur continuait donc d'enseigner
      // un niveau qu'on venait de lui retirer — visible sur la page Salaires,
      // qui déduit les niveaux des groupes et non de la liste des niveaux.
      //
      // On aligne donc la sélection sur ce que l'écran propose réellement.
      // Les groupes de formation ont leur propre section : ils restent cochés.
      // Tant qu'elle n'est pas chargée, on ne retire rien — sinon enregistrer
      // le professeur lui retirait ses groupes de formation.
      if (formationStatus !== 'ready') return
      const allowed = new Set([...(data || []).map((group) => group.id), ...formationGroupIds])
      setForm((current) => {
        const kept = (current.groups || []).filter((id) => allowed.has(id))
        return kept.length === (current.groups || []).length ? current : { ...current, groups: kept }
      })
    }
    load()
    return () => { cancelled = true }
  }, [canFetchGroups, form.levels, form.levelSubjects, packageLevelIds, levelsWithSubjects, formationStatus, formationGroupIds])

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (!validatePhone()) return
    setSaving(true)
    setNotice(null)
    try {
      await onSave({ ...form }, Boolean(teacher))
    } catch (err) {
      setNotice({ type: 'error', text: err.message || 'Une erreur est survenue' })
      setSaving(false)
    }
  }

  const editing = Boolean(teacher)

  return (
    <div className="teacher-form-page">
      <Header />
      <main className="teacher-form-content">
        <div className="teacher-form-heading">
          <button className="back-button" onClick={onClose}>← Retour à la liste</button>
          <h1>{editing ? 'Modifier le professeur' : 'Nouveau professeur'}</h1>
          <p>Renseignez les informations personnelles et professionnelles.</p>
        </div>
        <form onSubmit={handleSubmit}>
          <section className="teacher-card">
            <h2>Informations personnelles</h2>
            <label className="photo-drop">
              {form.photoFile || form.photo_url ? (
                <img
                  className="photo-drop-preview"
                  src={form.photoFile ? URL.createObjectURL(form.photoFile) : form.photo_url}
                  alt="Photo du professeur"
                />
              ) : (
                <>
                  <Icon name="upload" />
                  <span>Photo (drag & drop)</span>
                </>
              )}
              <input
                type="file"
                accept="image/*"
                onChange={(e) => set('photoFile', e.target.files?.[0] || null)}
              />
            </label>
            <div className="teacher-grid">
              <label>Prénom<input value={form.first_name} onChange={(e) => set('first_name', e.target.value)} required /></label>
              <label>Nom<input value={form.last_name} onChange={(e) => set('last_name', e.target.value)} required /></label>
              <label>CIN<input value={form.cin} onChange={(e) => set('cin', e.target.value)} required /></label>
              <label>
                Téléphone
                <input
                  type="tel"
                  inputMode="numeric"
                  value={form.phone}
                  onChange={(e) => setPhone(e.target.value)}
                  onBlur={validatePhone}
                  required
                />
                {phoneError && <small className="phone-error">{phoneError}</small>}
              </label>
            </div>
            <label>Adresse<input value={form.address} onChange={(e) => set('address', e.target.value)} /></label>
            <div className="teacher-date-status">
              <label>Date d'embauche<input type="date" value={form.hire_date} onChange={(e) => set('hire_date', e.target.value)} required /></label>
              <div className="teacher-active">
                <Toggle
                  checked={form.active}
                  onChange={(value) => {
                    set('active', value)
                    // Désactivé aujourd'hui : départ aujourd'hui, à corriger au besoin.
                    if (!value && teacher?.active && !form.departure_date) set('departure_date', accountingDayBucket())
                  }}
                />
                <span>Actif</span>
              </div>
            </div>
            {!form.active && (
              <label>
                Date de départ
                <input
                  type="date"
                  min={form.hire_date || undefined}
                  value={form.departure_date}
                  onChange={(e) => set('departure_date', e.target.value)}
                />
                <small>Ses bulletins restent visibles de son embauche jusqu'à ce mois.</small>
              </label>
            )}
          </section>

          <section className="teacher-card">
            <h2>Informations professionnelles</h2>

            {/* 1. Cycle(s) enseigné(s) */}
            <fieldset>
              <legend>Cycle(s) enseigné(s)</legend>
              {loadingOptions ? (
                <p className="teacher-options-loading">Chargement des cycles...</p>
              ) : (
                <div className="choice-grid">
                  {cycles.map((cycle) => (
                    <label className={form.cycles.includes(cycle.id) ? 'is-checked' : ''} key={cycle.id}>
                      <input type="checkbox" checked={form.cycles.includes(cycle.id)} onChange={() => toggle('cycles', cycle.id)} />
                      {cycle.name}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>

            {/* 2. Niveau(x) scolaire(s) */}
            <fieldset>
              <legend>Niveau(x) scolaire(s)</legend>
              {loadingOptions ? (
                <p className="teacher-options-loading">Chargement des niveaux...</p>
              ) : form.cycles.length === 0 ? (
                <p className="groups-placeholder">Sélectionnez d'abord un ou plusieurs cycles.</p>
              ) : (
                Object.entries(levelsByCycle).map(([cycle, cycleLevels]) => (
                  <div className="teacher-level-group" key={cycle}>
                    <strong className="teacher-level-cycle">{cycle}</strong>
                    <div className="choice-grid">
                      {cycleLevels.map((level) => (
                        <label className={form.levels.includes(level.id) ? 'is-checked' : ''} key={level.id}>
                          <input type="checkbox" checked={form.levels.includes(level.id)} onChange={() => toggleLevel(level.id)} />
                          {level.name}
                        </label>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </fieldset>

            {/* 3. Matières enseignées, par niveau — une matière peut être
                enseignée à un niveau et pas à un autre (ex. Économie en 2ème
                année Bac mais pas en 1ère) : la coder à plat, sans niveau,
                laissait croire que toute matière cochée valait pour tous les
                niveaux cochés. Sans objet sur les cycles au forfait. */}
            <fieldset>
              <legend>Matières enseignées</legend>
              {loadingOptions ? (
                <p className="teacher-options-loading">Chargement des matières...</p>
              ) : !teachesSubjectCycles ? (
                <p className="groups-placeholder">
                  {form.cycles.length === 0
                    ? "Sélectionnez d'abord un ou plusieurs cycles."
                    : "Sur ces cycles le professeur enseigne toutes les matières du niveau : il n'y a pas de matière à choisir."}
                </p>
              ) : subjectLevels.length === 0 ? (
                <p className="groups-placeholder">Sélectionnez d'abord un ou plusieurs niveaux ci-dessus.</p>
              ) : (
                subjectLevels.map((level) => (
                  <div className="teacher-level-group" key={level.id}>
                    <strong className="teacher-level-cycle">{level.name}</strong>
                    <div className="choice-grid">
                      {subjects.map((subject) => {
                        const checked = (form.levelSubjects[level.id] || []).includes(subject.id)
                        return (
                          <label className={checked ? 'is-checked' : ''} key={subject.id}>
                            <input type="checkbox" checked={checked} onChange={() => toggleLevelSubject(level.id, subject.id)} />
                            {subject.name}
                          </label>
                        )
                      })}
                    </div>
                  </div>
                ))
              )}
            </fieldset>

            {/* 4. Groupes */}
            <fieldset>
              <legend>Groupes</legend>
              {!canFetchGroups ? (
                <p className="groups-placeholder">
                  {teachesSubjectCycles
                    ? 'Complétez les champs ci-dessus (Cycles, Niveaux, Matières) pour voir les groupes disponibles'
                    : 'Complétez les champs ci-dessus (Cycles, Niveaux) pour voir les groupes disponibles'}
                </p>
              ) : groupsLoading ? (
                <p className="teacher-options-loading">Chargement des groupes...</p>
              ) : availableGroups.length === 0 ? (
                <p className="no-groups">Aucun groupe existant pour cette sélection — vous pourrez en créer un depuis le module Groupes</p>
              ) : (
                <div className="groups-grid">
                  {availableGroups.map((group) => (
                    <label className={form.groups.includes(group.id) ? 'is-checked' : ''} key={group.id}>
                      <div className="group-info">
                        <input type="checkbox" checked={form.groups.includes(group.id)} onChange={() => toggle('groups', group.id)} />
                        <div>
                          <strong>{group.name}</strong>
                          <span>
                            {[group.levels?.cycles?.name, group.levels?.name].filter(Boolean).join(' · ') || 'Groupe'}
                            {group.studentsCount > 0 ? ` · ${group.studentsCount} élève${group.studentsCount > 1 ? 's' : ''}` : ''}
                          </span>
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </fieldset>

            {/* 5. Groupes de formation */}
            <fieldset>
              <legend>Groupes de formation</legend>
              {formationStatus === 'loading' ? (
                <p className="teacher-options-loading">Chargement des formations...</p>
              ) : formationStatus === 'error' ? (
                <p className="no-groups">Les groupes de formation n'ont pas pu être chargés.</p>
              ) : formationsWithGroups.length === 0 ? (
                <p className="no-groups">Aucun groupe de formation — vous pourrez en créer un depuis le module Groupes</p>
              ) : (
                formationsWithGroups.map((formation) => (
                  <div className="teacher-level-group" key={formation.id}>
                    <strong className="teacher-level-cycle">{formation.name}</strong>
                    <div className="groups-grid">
                      {formation.groups.map((group) => (
                        <label className={form.groups.includes(group.id) ? 'is-checked' : ''} key={group.id}>
                          <div className="group-info">
                            <input type="checkbox" checked={form.groups.includes(group.id)} onChange={() => toggle('groups', group.id)} />
                            <div>
                              <strong>{group.name}</strong>
                              <span>
                                {group.levelName || 'Formation'}
                                {group.studentsCount > 0 ? ` · ${group.studentsCount} élève${group.studentsCount > 1 ? 's' : ''}` : ''}
                              </span>
                            </div>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </fieldset>

            {/* 6. Type de rémunération */}
            <fieldset className="payment-type">
              <legend>Type de rémunération</legend>
              <div>
                <button type="button" onClick={() => set('remuneration_type', 'fixe')} className={form.remuneration_type === 'fixe' ? 'is-selected' : ''}>Fixe</button>
                <button type="button" onClick={() => set('remuneration_type', 'pourcentage')} className={form.remuneration_type === 'pourcentage' ? 'is-selected' : ''}>Pourcentage</button>
              </div>
            </fieldset>

            {form.remuneration_type === 'pourcentage' ? (
              <>
              {form.cycles.length > 1 ? (
                <fieldset className="rates">
                  <legend>Taux par cycle (%)</legend>
                  <div className="rates-grid">
                    {form.cycles.map((cycleId) => (
                      <label key={cycleId}>
                        <span>{cycleName[cycleId] || 'Cycle'}</span>
                        <span>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            value={form.cycle_rates?.[cycleId] || ''}
                            onChange={(e) => setRate(cycleId, e.target.value)}
                            required
                          />
                          %
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : form.cycles.length === 1 ? (
                <label className="salary-field">
                  Taux (%) — {cycleName[form.cycles[0]] || 'Cycle'}
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={form.cycle_rates?.[form.cycles[0]] || ''}
                    onChange={(e) => setRate(form.cycles[0], e.target.value)}
                    required
                  />
                </label>
              ) : selectedFormations.length === 0 ? (
                <p className="groups-placeholder">Sélectionnez au moins un cycle ou un groupe de formation pour définir les taux.</p>
              ) : null}
              {/* Une formation n'a pas de cycle : son taux se saisit à part. */}
              {selectedFormations.length > 0 && (
                <fieldset className="rates">
                  <legend>Taux par formation (%)</legend>
                  <div className="rates-grid">
                    {selectedFormations.map((formation) => {
                      const key = formationRateKey(formation.id)
                      return (
                        <label key={formation.id}>
                          <span>{formation.name}</span>
                          <span>
                            <input
                              type="number"
                              min="0"
                              max="100"
                              value={form.cycle_rates?.[key] || ''}
                              onChange={(e) => setRate(key, e.target.value)}
                              required
                            />
                            %
                          </span>
                        </label>
                      )
                    })}
                  </div>
                </fieldset>
              )}
              </>
            ) : (
              <label className="salary-field">
                Montant mensuel (DH)
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={form.fixed_salary}
                  onChange={(e) => set('fixed_salary', e.target.value)}
                  required
                />
                <small>
                  {form.fixed_salary ? `${Number(form.fixed_salary).toLocaleString('fr-FR')} DH` : ''}
                </small>
              </label>
            )}
          </section>

          <footer className="teacher-form-footer">
            <Toast notice={notice} />
            <button type="button" onClick={onClose}>Annuler</button>
            <button type="submit" disabled={saving}>
              {saving ? 'Enregistrement...' : 'Enregistrer'}
            </button>
          </footer>
        </form>
      </main>
    </div>
  )
}
