import { useEffect, useState } from 'react'
import './App.css'
import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom'
import Sidebar from './components/SideBar/Sidebar'
import Icon from './components/Icon'
import Dashboard from './components/Dashboard/Dashboard'
import Login from './components/login/Login'
import Branches from './components/Branches/Branches'
import Users from './components/Users/Users'
import { AuthProvider, useAuth } from './context/AuthContext'
import { BranchProvider } from './context/BranchContext'
import ProtectedRoute from './components/ProtectedRoute'
import OfflineBanner from './components/shared/OfflineBanner'
import NoAccess from './components/NoAccess'
import Settings from './components/Settings/Settings'
import Teachers from './components/Teachers/TeachersPage'
import Groups from './components/Groups/GroupsPage'
import Students from './components/Students/StudentsPage'
import AttendancePage from './components/Attendance/AttendancePage'
import FeesPage from './components/Accounting/FeesPage'
import RegistrationFeesPage from './components/Accounting/RegistrationFeesPage'
import FormationFeesPage from './components/Accounting/FormationFeesPage'
import DelinquenciesPage from './components/Accounting/DelinquenciesPage'
import SalariesPage from './components/Accounting/SalariesPage'
import ExpensesPage from './components/Accounting/ExpensesPage'
import NetProfitPage from './components/Accounting/NetProfitPage'
import TeacherSpace from './components/TeacherSpace/TeacherSpace'
import ReportsPage from './components/Reports/ReportsPage'
import { firstAllowedPath } from './permissionRoutes'

const sidebarSections = [
  {
    title: 'Navigation',
    items: [
      { label: 'Dashboard', icon: 'grid', path: '/dashboard', requiredPerm: 'dashboard' },
      { label: 'Étudiants', icon: 'users', path: '/students', requiredPerm: 'students' },
      { label: 'Pointages', icon: 'calendar', path: '/pointages', requiredPerm: 'attendance' },
      { label: 'Groupes', icon: 'layers', path: '/groups', requiredPerm: 'groups' },
      { label: 'Professeurs', icon: 'cap', path: '/teachers', requiredPerm: 'teachers' },
      {
        label: 'Comptabilité',
        icon: 'calculator',
        path: '/accounting',
        requiredPerm: ['tuition', 'late_payments', 'teacher_salaries', 'expenses', 'teacher_advances', 'net_profit'],
        children: [
          { label: 'Frais de scolarité', path: '/accounting/fees', requiredPerm: 'tuition' },
          { label: "Frais d'inscription", path: '/accounting/registration-fees', requiredPerm: 'tuition' },
          // Les formations partagent la permission « tuition » : c'est le même
          // métier d'encaissement, aucune colonne de user_permissions à ajouter.
          { label: 'Frais de formation', path: '/accounting/formations', requiredPerm: 'tuition' },
          { label: 'Retards & Impayés', path: '/accounting/delinquencies', requiredPerm: 'late_payments' },
          { label: 'Salaires Profs', path: '/accounting/salaries', requiredPerm: 'teacher_salaries' },
          // Avances des profs est un onglet de Charges : la page s'ouvre avec
          // l'une ou l'autre permission, et n'affiche que les onglets permis.
          { label: 'Charges', path: '/accounting/expenses', requiredPerm: ['expenses', 'teacher_advances'] },
          { label: 'Bénéfice net', path: '/accounting/profit', requiredPerm: 'net_profit' },
        ],
      },
      { label: 'Bulletins', icon: 'clipboard', path: '/reports', requiredPerm: 'reports' },
      { label: 'Paramètres', icon: 'settings', path: '/settings', requiredPerm: 'settings' },
    ],
  },
  {
    title: 'Administration',
    separated: true,
    items: [
      { label: 'Utilisateurs', icon: 'users', path: '/users', requiredPerm: 'administration' },
      { label: 'Succursales', icon: 'building', path: '/branches', requiredPerm: 'administration' },
    ],
  },
]

function DashboardLayout() {
  const [menuOpen, setMenuOpen] = useState(false)
  const closeMenu = () => setMenuOpen(false)

  // Tiroir de navigation ouvert (mobile/tablette) : la page derrière ne doit pas
  // défiler sous le doigt, et Échap doit refermer comme n'importe quel calque.
  useEffect(() => {
    if (!menuOpen) return undefined
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event) => {
      if (event.key === 'Escape') closeMenu()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  return (
    <div className="dashboard-shell">
      <button
        type="button"
        className="menu-toggle"
        aria-label={menuOpen ? 'Fermer le menu de navigation' : 'Ouvrir le menu de navigation'}
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <Icon name="menu" />
      </button>

      <div
        className={`sidebar-backdrop${menuOpen ? ' is-open' : ''}`}
        onClick={closeMenu}
        aria-hidden="true"
      />

      <Sidebar sections={sidebarSections} open={menuOpen} onNavigate={closeMenu} />
      <Outlet />
    </div>
  )
}

function CatchAllRedirect() {
  const { permissions } = useAuth()
  return <Navigate to={firstAllowedPath(permissions)} replace />
}

function App() {
  return (
    <AuthProvider>
      <BranchProvider>
        <OfflineBanner />
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<Navigate to="/login" replace />} />
            <Route path="/login" element={<Login />} />
            <Route path="/prof" element={<ProtectedRoute requiredPerm="teacher_space"><TeacherSpace /></ProtectedRoute>} />
            <Route element={<ProtectedRoute />}>
              <Route element={<DashboardLayout />}>
                <Route path="/dashboard" element={<ProtectedRoute requiredPerm="dashboard"><Dashboard /></ProtectedRoute>} />
                <Route path="/students" element={<ProtectedRoute requiredPerm="students"><Students /></ProtectedRoute>} />
                <Route path="/pointages" element={<ProtectedRoute requiredPerm="attendance"><AttendancePage /></ProtectedRoute>} />
                <Route path="/groups" element={<ProtectedRoute requiredPerm="groups"><Groups /></ProtectedRoute>} />
                <Route path="/teachers" element={<ProtectedRoute requiredPerm="teachers"><Teachers /></ProtectedRoute>} />
                <Route path="/accounting/fees" element={<ProtectedRoute requiredPerm="tuition"><FeesPage /></ProtectedRoute>} />
                <Route path="/accounting/registration-fees" element={<ProtectedRoute requiredPerm="tuition"><RegistrationFeesPage /></ProtectedRoute>} />
                <Route path="/accounting/formations" element={<ProtectedRoute requiredPerm="tuition"><FormationFeesPage /></ProtectedRoute>} />
                <Route path="/accounting/delinquencies" element={<ProtectedRoute requiredPerm="late_payments"><DelinquenciesPage /></ProtectedRoute>} />
                <Route path="/accounting/salaries" element={<ProtectedRoute requiredPerm="teacher_salaries"><SalariesPage /></ProtectedRoute>} />
                <Route path="/accounting/expenses" element={<ProtectedRoute requiredPerm={['expenses', 'teacher_advances']}><ExpensesPage /></ProtectedRoute>} />
                <Route path="/accounting/profit" element={<ProtectedRoute requiredPerm="net_profit"><NetProfitPage /></ProtectedRoute>} />
                <Route path="/reports" element={<ProtectedRoute requiredPerm="reports"><ReportsPage /></ProtectedRoute>} />
                <Route path="/settings" element={<ProtectedRoute requiredPerm="settings"><Settings /></ProtectedRoute>} />
                <Route path="/branches" element={<ProtectedRoute requiredPerm="administration"><Branches /></ProtectedRoute>} />
                <Route path="/users" element={<ProtectedRoute requiredPerm="administration"><Users /></ProtectedRoute>} />
                <Route path="/no-access" element={<NoAccess />} />
                <Route path="*" element={<CatchAllRedirect />} />
              </Route>
            </Route>
          </Routes>
        </BrowserRouter>
      </BranchProvider>
    </AuthProvider>
  )
}

export default App
