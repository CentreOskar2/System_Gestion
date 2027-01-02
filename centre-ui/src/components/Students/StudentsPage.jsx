import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import Header from '../shared/Header'
import StudentsToolbar from './StudentsToolbar'
import StudentsFilters from './StudentsFilters'
import useStudentFilters from './useStudentFilters'
import StudentsTable from './StudentsTable'
import AttendanceModal from './modals/AttendanceModal'
import AbsenceSheetModal from './modals/AbsenceSheetModal'
import StudentSheetModal from './modals/StudentSheetModal'
import DeleteStudentDialog from './modals/DeleteStudentDialog'
import EnrollmentPage from './enrollment/EnrollmentPage'
import { fetchCatalog, fetchStudents, fetchUserBranchIds, setStudentStatus } from './enrollment/enrollmentApi'
import { useBranch } from '../../context/BranchContext'
import { useAuth } from '../../context/AuthContext'

import './Students.css'

// Rôles qui gèrent tout le centre : ils peuvent supprimer n'importe quel élève.
// Les autres (secrétaires) seulement ceux de leurs succursales assignées.
const CENTER_WIDE_ROLES = ['super_admin', 'admin', 'director']

export default function StudentsPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const { selectedBranch } = useBranch()
  const { user, role } = useAuth()
  const isCenterWide = CENTER_WIDE_ROLES.includes(role)
  const [myBranchIds, setMyBranchIds] = useState([])
  const [deletingStudent, setDeletingStudent] = useState(null)
  const [items, setItems] = useState([])
  const [catalog, setCatalog] = useState(null)
  const [loading, setLoading] = useState(true)
  const { shownStudents, reset: resetFilters, filterProps } = useStudentFilters({
    items,
    catalog,
    initialQuery: location.state?.query || '',
  })
  const [attendanceStudent, setAttendanceStudent] = useState(null)
  // La fiche d'absence a sa propre adresse : ?absence=form (choix du professeur,
  // niveau, matière, groupe) puis ?absence=list (la liste générée). Ainsi le
  // bouton « retour » du navigateur ramène de la liste au choix, puis à la
  // liste des élèves — et non plus directement à la page d'avant (Dashboard).
  const [searchParams, setSearchParams] = useSearchParams()
  const absenceView = searchParams.get('absence')
  // Entrées d'historique ajoutées par cette page : fermer la fiche les retire,
  // pour qu'un « retour » ultérieur ne rouvre pas une fiche déjà fermée.
  const absenceHistory = useRef({ form: false, list: false })
  const [sheetStudent, setSheetStudent] = useState(null)
  const [editingStudent, setEditingStudent] = useState(null)
  const [isEnrolling, setIsEnrolling] = useState(location.state?.quick === 'enroll' || Boolean(location.state?.enroll))
  // Élève à ouvrir dès que la liste est chargée (arrivée depuis la recherche du bandeau).
  const [pendingFocusId, setPendingFocusId] = useState(location.state?.focusStudentId || null)
  const [consumedNavKey, setConsumedNavKey] = useState(null)

  // La recherche du bandeau transmet son terme (et l'élève à ouvrir) par l'état
  // de navigation. Il est appliqué pendant le rendu — le motif React
  // d'ajustement d'état — et non dans un effet : la liste s'affiche donc
  // directement filtrée, sans passer par un rendu intermédiaire non filtré.
  // `location.key` change à chaque navigation, y compris vers le même élève.
  const navSearch = location.state?.query
  const navFocusId = location.state?.focusStudentId
  if (consumedNavKey !== location.key && (typeof navSearch === 'string' || navFocusId)) {
    setConsumedNavKey(location.key)
    if (typeof navSearch === 'string') resetFilters(navSearch)
    setPendingFocusId(navFocusId || null)
  }

  const refresh = async () => {
    setLoading(true)
    try {
      const [nextCatalog, students] = await Promise.all([fetchCatalog(), fetchStudents(selectedBranch)])
      setCatalog(nextCatalog)
      setItems(students)
    } catch (err) {
      console.error(err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    Promise.all([fetchCatalog(), fetchStudents(selectedBranch)])
      .then(([nextCatalog, students]) => {
        if (!active) return
        setCatalog(nextCatalog)
        setItems(students)
        setLoading(false)
      })
      .catch((err) => {
        if (active) {
          console.error(err)
          setLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [selectedBranch])

  // Succursales de la secrétaire connectée (inutile pour un rôle « centre »).
  useEffect(() => {
    if (isCenterWide || !user?.id) return undefined
    let cancelled = false
    fetchUserBranchIds(user.id)
      .then((ids) => {
        if (!cancelled) setMyBranchIds(ids)
      })
      .catch((err) => console.error(err))
    return () => {
      cancelled = true
    }
  }, [isCenterWide, user?.id])

  // Une secrétaire ne supprime que les élèves de SES succursales : un élève
  // d'une autre succursale n'a pas de bouton, même si elle l'affiche.
  const canDeleteStudent = (student) =>
    isCenterWide || (Boolean(student.branch_id) && myBranchIds.includes(student.branch_id))

  const handleStudentDeleted = (student) => {
    setItems((list) => list.filter((item) => item.id !== student.id))
    setDeletingStudent(null)
  }

  const handleToggleStatus = async (studentId) => {
    const student = items.find((item) => item.id === studentId)
    if (!student) return
    const newStatus = student.active ? 'inactive' : 'active'
    try {
      await setStudentStatus(studentId, newStatus)
      setItems((list) =>
        list.map((item) =>
          item.id === studentId ? { ...item, active: newStatus === 'active' } : item
        )
      )
    } catch (err) {
      console.error(err)
    }
  }

  const handleFinishEnrollment = async () => {
    setIsEnrolling(false)
    await refresh()
  }

  const handleFinishEdit = async () => {
    setEditingStudent(null)
    await refresh()
  }

  // Fiche affichée : celle ouverte depuis le tableau, sinon celle demandée par
  // la recherche du bandeau une fois la liste chargée. La déduire évite d'avoir
  // à la « pousser » depuis un effet quand les élèves finissent d'arriver.
  const focusedStudent =
    !sheetStudent && pendingFocusId && !loading
      ? items.find((student) => student.id === pendingFocusId) || null
      : null
  const openSheetStudent = sheetStudent || focusedStudent

  const closeSheet = () => {
    setSheetStudent(null)
    setPendingFocusId(null)
  }

  const handleOpenEdit = (student) => {
    closeSheet()
    setAttendanceStudent(null)
    setEditingStudent(student)
  }

  const sanitizeRedirect = (path) => {
    if (typeof path !== 'string' || !path) return '/students'
    if (!path.startsWith('/') || path.startsWith('//')) return '/students'
    if (/^(https?:|javascript:|data:)/i.test(path)) return '/students'
    return path
  }

  useEffect(() => {
    if (location.state?.quick) navigate(sanitizeRedirect(location.pathname), { replace: true, state: null })
  }, [location, navigate])

  if (isEnrolling) {
    return (
      <EnrollmentPage
        catalog={catalog}
        close={() => setIsEnrolling(false)}
        finish={handleFinishEnrollment}
      />
    )
  }

  if (editingStudent) {
    return (
      <EnrollmentPage
        catalog={catalog}
        close={() => setEditingStudent(null)}
        finish={handleFinishEdit}
        student={editingStudent}
        mode="edit"
      />
    )
  }

  if (absenceView) {
    const showAbsenceList = () => {
      absenceHistory.current.list = true
      setSearchParams({ absence: 'list' })
    }
    const backToAbsenceForm = () => {
      if (absenceHistory.current.list) {
        absenceHistory.current.list = false
        navigate(-1)
      } else {
        setSearchParams({ absence: 'form' }, { replace: true })
      }
    }
    const closeAbsenceSheet = () => {
      const steps = (absenceView === 'list' && absenceHistory.current.list ? 1 : 0) + (absenceHistory.current.form ? 1 : 0)
      absenceHistory.current = { form: false, list: false }
      if (steps > 0) navigate(-steps)
      else setSearchParams({}, { replace: true })
    }
    return (
      <AbsenceSheetModal
        view={absenceView}
        onShowList={showAbsenceList}
        onBackToForm={backToAbsenceForm}
        close={closeAbsenceSheet}
      />
    )
  }

  return (
    <div className="students-page">
      <Header />
      <main className="students-content">
        <StudentsToolbar
          onAddStudent={() => setIsEnrolling(true)}
          onOpenAbsenceSheet={() => {
            absenceHistory.current = { form: true, list: false }
            setSearchParams({ absence: 'form' })
          }}
        />
        <StudentsFilters {...filterProps} />
        {loading ? (
          <div className="students-loading">Chargement des étudiants...</div>
        ) : (
          <StudentsTable
            catalog={catalog}
            students={shownStudents}
            onOpenSheet={setSheetStudent}
            onEditStudent={handleOpenEdit}
            onToggleStatus={handleToggleStatus}
            onOpenAttendance={setAttendanceStudent}
            canDeleteStudent={canDeleteStudent}
            onDeleteStudent={setDeletingStudent}
          />
        )}
      </main>
      {deletingStudent && (
        <DeleteStudentDialog
          student={deletingStudent}
          onCancel={() => setDeletingStudent(null)}
          onDeleted={handleStudentDeleted}
        />
      )}
      {attendanceStudent && (
        <AttendanceModal
          student={attendanceStudent}
          close={() => setAttendanceStudent(null)}
        />
      )}
      {openSheetStudent && (
        <StudentSheetModal
          student={openSheetStudent}
          catalog={catalog}
          close={closeSheet}
        />
      )}
    </div>
  )
}
