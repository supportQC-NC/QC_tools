import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { estComptePrestataire } from '../../config/adminModules';

const PrivateRoute = () => {
  const { userInfo } = useSelector((state) => state.auth);
  const { pathname } = useLocation();

  if (!userInfo) return <Navigate to='/login' replace />;

  // Compte PRESTATAIRE (Infodis) : tout l'applicatif hors de son espace lui
  // est ferme cote serveur (403) — on redirige donc les ecrans (espace
  // d'equipe, taches, Mon menu, accueil...) vers ses interventions, en
  // laissant le profil accessible (changement de mot de passe).
  if (
    estComptePrestataire(userInfo) &&
    !pathname.startsWith('/prestataire') &&
    !pathname.startsWith('/profile')
  ) {
    return <Navigate to='/prestataire/tickets' replace />;
  }

  return <Outlet />;
};
export default PrivateRoute;
