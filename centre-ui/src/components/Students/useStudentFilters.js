import { useEffect, useMemo, useState } from 'react'
import { fetchFormationCatalog, formationLevelLabel } from '../Formations/formationsApi'

// Onglet « Formations », placé après les cycles. Valeur réservée : un cycle
// qui s'appellerait « Formations » ne doit pas se confondre avec lui.
const FORMATIONS_TAB = '__formations__'

// Choix « Toutes les formations » de la case Formation, hors de l'onglet :
// l'élève suit au moins une formation, peu importe laquelle.
const ANY_FORMATION = '__any__'

// Filtres de la liste des élèves, communs aux pages Étudiants et Frais de
// scolarité : cycle, niveau, matière, formation, groupe, statut et recherche.
// Chaque élève porte : name, code, phone, cycle, level, chosen, active, groupIds
// et formations. `formationsTab` : proposer l'onglet des élèves en formation.
//
// Renvoie les élèves retenus, et les propriétés à passer à StudentsFilters.
export default function useStudentFilters({ items, catalog, initialQuery = '', formationsTab = true }) {
  const [query, setQuery] = useState(initialQuery)
  const [activeCycle, setActiveCycle] = useState('Tous')
  const [activeLevel, setActiveLevel] = useState('Tous')
  const [activeSubject, setActiveSubject] = useState('Tous')
  const [activeGroup, setActiveGroup] = useState('')
  const [activeStatus, setActiveStatus] = useState('') // '', 'active' ou 'inactive'
  // Case Formation ('' = pas de filtre) et, dans l'onglet Formations, niveau
  // de formation.
  const [formationCatalog, setFormationCatalog] = useState(null)
  const [activeFormation, setActiveFormation] = useState('')
  const [activeFormationLevel, setActiveFormationLevel] = useState('')
  const isFormationTab = activeCycle === FORMATIONS_TAB

  // Catalogue des formations (formations, niveaux) pour la case Formation,
  // l'onglet Formations et le libellé des groupes de formation. Il ne dépend
  // pas de la succursale. En cas d'échec la page reste utilisable : l'onglet
  // s'affiche quand même si des élèves suivent une formation, seulement sans
  // le choix de la formation ni du niveau.
  useEffect(() => {
    let active = true
    fetchFormationCatalog()
      .then((data) => {
        if (active) setFormationCatalog(data)
      })
      .catch((err) => console.error(err))
    return () => {
      active = false
    }
  }, [])

  // Élèves retenus par le cycle, le niveau et la matière — mais pas encore par
  // le groupe, le statut ni la recherche. C'est ce périmètre qui alimente la
  // liste des groupes proposés : filtrer aussi sur le groupe la réduirait au seul groupe
  // choisi, et filtrer sur la recherche la ferait fondre à chaque frappe.
  //
  // Dans l'onglet Formations, ce périmètre devient : les élèves qui suivent au
  // moins une formation (arrêtées exclues, voir fetchStudents), puis la
  // formation et le niveau de formation choisis. Ailleurs, la case Formation
  // s'ajoute au cycle, au niveau et à la matière.
  const scopedStudents = useMemo(
    () =>
      items.filter((student) => {
        const formations = student.formations || []
        const matchesFormation =
          !activeFormation ||
          (activeFormation === ANY_FORMATION
            ? formations.length > 0
            : formations.some((f) => f.formationId === activeFormation))
        if (isFormationTab) {
          return (
            formations.length > 0 &&
            matchesFormation &&
            (!activeFormationLevel || formations.some((f) => f.formationLevelId === activeFormationLevel))
          )
        }
        return (
          (activeCycle === 'Tous' || student.cycle === activeCycle) &&
          (activeLevel === 'Tous' || student.level === activeLevel) &&
          (activeSubject === 'Tous' || student.chosen?.includes(activeSubject)) &&
          matchesFormation
        )
      }),
    [items, isFormationTab, activeFormation, activeFormationLevel, activeCycle, activeLevel, activeSubject]
  )

  const shownStudents = useMemo(
    () =>
      scopedStudents.filter(
        (student) =>
          (!activeStatus || Boolean(student.active) === (activeStatus === 'active')) &&
          (!activeGroup ||
            student.groupIds?.includes(activeGroup) ||
            student.formations?.some((formation) => formation.groupId === activeGroup)) &&
          `${student.name} ${student.code} ${student.phone}`
            .toLowerCase()
            .includes(query.toLowerCase())
      ),
    [scopedStudents, query, activeGroup, activeStatus]
  )

  // Groupes proposés au filtre : TOUS les groupes du niveau choisi, lus dans le
  // catalogue — pas seulement ceux où se trouvent les élèves déjà affichés.
  // Un groupe vide reste une information utile, et le masquer donnait
  // l'impression que des groupes manquaient.
  //
  // Le rattachement testé est celui DU GROUPE (`group.level_id`), pas celui des
  // élèves : un élève de 2 BAC inscrit dans un groupe de 3 AC ne doit pas faire
  // remonter ce groupe ici.
  const groups = useMemo(() => {
    const formationLevelsById = formationCatalog?.levelsById || {}
    const formationIdOf = (group) => formationLevelsById[group.formation_level_id]?.formation_id
    // Groupes de formation retenus par `keep`. Plusieurs formations peuvent
    // avoir leur « Groupe 1 » : le libellé porte la formation et le niveau,
    // sauf ce que les filtres déjà choisis rendent évident.
    const formationGroups = (keep, { showFormation = true, showLevel = true } = {}) =>
      (catalog?.groups || [])
        .filter((group) => group.formation_level_id && keep(group))
        .map((group) => {
          const level = formationLevelsById[group.formation_level_id]
          const parts = [group.name]
          if (showLevel) parts.push(level ? (showFormation ? formationLevelLabel(level) : level.name) : 'Formation')
          if (group.status && group.status !== 'active') parts.push('inactif')
          return { id: group.id, name: parts.join(' · ') }
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'fr'))

    if (isFormationTab) {
      // Onglet Formations : seulement les groupes de formation, restreints au
      // niveau ou à la formation choisis.
      return formationGroups(
        (group) =>
          activeFormationLevel
            ? group.formation_level_id === activeFormationLevel
            : !activeFormation || formationIdOf(group) === activeFormation,
        { showFormation: !activeFormation, showLevel: !activeFormationLevel }
      )
    }

    // Hors de l'onglet, les groupes de formation suivent les groupes scolaires
    // dans le même menu. N'ayant ni cycle, ni niveau, ni matière, ils ne sont
    // proposés que si aucun de ces filtres n'est choisi — ou si une formation
    // l'est, auquel cas seuls ses groupes apparaissent.
    let trainingGroups = []
    if (activeFormation && activeFormation !== ANY_FORMATION) {
      trainingGroups = formationGroups((group) => formationIdOf(group) === activeFormation, { showFormation: false })
    } else if (
      activeFormation === ANY_FORMATION ||
      (activeCycle === 'Tous' && activeLevel === 'Tous' && activeSubject === 'Tous')
    ) {
      trainingGroups = formationGroups(() => true)
    }

    const levelsById = Object.fromEntries((catalog?.levels || []).map((level) => [level.id, level]))
    const selectedLevelId = activeLevel !== 'Tous' ? catalog?.levelByName?.[activeLevel]?.id : null
    const selectedCycleId = activeCycle !== 'Tous' ? catalog?.cycleByName?.[activeCycle]?.id : null

    const list = (catalog?.groups || []).filter((group) => {
      // Les groupes de formation sont ajoutés à part (trainingGroups).
      if (group.formation_level_id) return false
      if (selectedLevelId) return group.level_id === selectedLevelId
      if (selectedCycleId) return levelsById[group.level_id]?.cycle_id === selectedCycleId
      return true
    })

    // Plusieurs groupes peuvent porter le même nom — « 2 BAC PC 2 » existe en
    // actif et en désactivé, « Groupe 1 » en trois exemplaires. Sans distinction
    // le menu propose des options identiques et on ne sait pas laquelle on choisit.
    const timesUsed = new Map()
    for (const group of list) timesUsed.set(group.name, (timesUsed.get(group.name) || 0) + 1)

    const schoolGroups = list
      .map((group) => {
        const parts = [group.name]
        if (timesUsed.get(group.name) > 1) {
          const discriminant =
            catalog?.filiereById?.[group.filiere_id]?.name || levelsById[group.level_id]?.name
          if (discriminant) parts.push(discriminant)
        }
        if (group.status && group.status !== 'active') parts.push('inactif')
        return { id: group.id, name: parts.join(' · ') }
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'))

    return [...schoolGroups, ...trainingGroups]
  }, [catalog, activeLevel, activeCycle, activeSubject, isFormationTab, formationCatalog, activeFormation, activeFormationLevel])

  // Changer de niveau peut faire disparaître le groupe sélectionné. Sans cela il
  // resterait actif mais introuvable dans le menu, et viderait le tableau sans
  // qu'on comprenne pourquoi. Ajustement pendant le rendu, comme ailleurs dans
  // l'application, plutôt que dans un effet.
  if (activeGroup && !groups.some((group) => group.id === activeGroup)) {
    setActiveGroup('')
  }

  // Chaque carte compte tous ses élèves, actifs et désactivés ; le nombre de
  // désactivés est rappelé en dessous.
  const cycleTabs = useMemo(() => {
    const counts = (list) => ({
      count: list.length,
      inactiveCount: list.filter((student) => !student.active).length,
    })
    const all = [{ name: 'Tous', ...counts(items) }]
    const cycles = (catalog?.cycles || []).map((cycle) => ({
      name: cycle.name,
      ...counts(items.filter((student) => student.cycle === cycle.name)),
    }))
    // Les élèves inscrits à au moins une formation, qu'ils suivent aussi un
    // cycle ou non. L'onglet n'apparaît que si le centre a des formations.
    const formationStudents = items.filter((student) => student.formations?.length > 0)
    const formationTab =
      formationsTab && (formationStudents.length > 0 || formationCatalog?.formations?.length > 0)
        ? [{ name: FORMATIONS_TAB, label: 'Formations', ...counts(formationStudents) }]
        : []
    return [...all, ...cycles, ...formationTab]
  }, [catalog, items, formationCatalog, formationsTab])

  const formations = useMemo(
    () =>
      (formationCatalog?.formations || []).map((formation) => ({
        id: formation.id,
        name: formation.status === 'inactive' ? `${formation.name} · inactive` : formation.name,
      })),
    [formationCatalog]
  )

  // Niveaux de la formation choisie ; sans formation choisie, tous les niveaux,
  // préfixés du nom de leur formation pour rester reconnaissables.
  const formationLevels = useMemo(() => {
    if (activeFormation) {
      return (formationCatalog?.levelsByFormation?.[activeFormation] || []).map((level) => ({
        id: level.id,
        name: level.name,
      }))
    }
    return (formationCatalog?.levels || [])
      .map((level) => ({ id: level.id, name: formationLevelLabel(level) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  }, [formationCatalog, activeFormation])

  const subjects = useMemo(() => (catalog?.subjects || []).map((subject) => subject.name), [catalog])

  const levels = useMemo(() => {
    if (activeCycle === 'Tous') {
      return [...new Set((catalog?.levels || []).map((level) => level.name))].sort()
    }
    return catalog?.levelsByCycle?.[activeCycle] || []
  }, [catalog, activeCycle])

  const handleCycleChange = (cycle) => {
    setActiveCycle(cycle)
    setActiveLevel('Tous')
    setActiveSubject('Tous')
    setActiveGroup('')
    setActiveFormation('')
    setActiveFormationLevel('')
  }

  // Changer de formation vide le niveau ; le groupe, lui, est remis à zéro par
  // l'ajustement plus haut s'il n'appartient plus à la sélection.
  const handleFormationChange = (formationId) => {
    setActiveFormation(formationId)
    setActiveFormationLevel('')
  }

  // Repart de la liste entière, avec une recherche (arrivée depuis le bandeau).
  const reset = (nextQuery = '') => {
    handleCycleChange('Tous')
    setActiveStatus('')
    setQuery(nextQuery)
  }

  return {
    shownStudents,
    reset,
    filterProps: {
      cycles: cycleTabs,
      activeCycle,
      onCycleChange: handleCycleChange,
      levels,
      activeLevel,
      onLevelChange: setActiveLevel,
      subjects,
      activeSubject,
      onSubjectChange: setActiveSubject,
      groups,
      activeGroup,
      onGroupChange: setActiveGroup,
      activeStatus,
      onStatusChange: setActiveStatus,
      formationMode: isFormationTab,
      anyFormationValue: ANY_FORMATION,
      formations,
      activeFormation,
      onFormationChange: handleFormationChange,
      formationLevels,
      activeFormationLevel,
      onFormationLevelChange: setActiveFormationLevel,
      studentsCount: shownStudents.length,
      searchQuery: query,
      onSearchChange: setQuery,
    },
  }
}
