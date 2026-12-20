// src/screens/admin/AdminEquipeDetailScreen.jsx
//
// Détail d'une équipe : infos + gestion des membres (ajout / retrait),
// édition (nom/description/responsable via la modale) et suppression.
// Espace de GESTION du responsable (décision client du 21/12/2026) :
//   - présence temps réel des membres (en ligne / vu il y a X) + compte
//     actif/désactivé ;
//   - synthèse des tâches de l'équipe (compteurs + retards) avec changement
//     de statut et RÉASSIGNATION rapide ;
//   - réinitialisation du mot de passe d'un membre (mot de passe temporaire
//     généré côté serveur, affiché UNE fois).
import React, { useMemo, useState } from "react";
import { useSelector } from "react-redux";
import { useParams, useNavigate, Link } from "react-router-dom";
import {
  HiArrowLeft,
  HiPencil,
  HiTrash,
  HiUserAdd,
  HiUserGroup,
  HiUser,
  HiOfficeBuilding,
  HiX,
  HiExclamationCircle,
  HiSearch,
  HiKey,
  HiClipboardList,
  HiClipboardCopy,
  HiCheck,
} from "react-icons/hi";
import {
  useGetTeamByIdQuery,
  useDeleteTeamMutation,
  useAddTeamMembersMutation,
  useRemoveTeamMemberMutation,
  useResetTeamMemberPasswordMutation,
} from "../../slices/teamApiSlice";
import {
  useGetTasksQuery,
  useUpdateTaskMutation,
  useUpdateTaskStatutMutation,
} from "../../slices/taskApiSlice";
import { useGetAssignableUsersQuery } from "../../slices/userApiSlice";
import { usePresence } from "../../presenceClient";
import EquipeModal from "../../components/Admin/EquipeModal";
import Modal from "../../components/ui/Modal/Modal";
import "./AdminEquipesScreen.css";

const initials = (u) =>
  `${(u?.prenom || "").charAt(0)}${(u?.nom || "").charAt(0)}`.toUpperCase() || "?";

// Libellés de présence (mêmes règles que le panneau participants du chat).
const STATUS_LABEL = {
  actif: "En ligne",
  absent: "Absent",
  occupe: "Ne pas déranger",
  offline: "Hors ligne",
};

// « Vu il y a X » à partir de lastSeenAt (membre hors ligne).
const seenText = (d) => {
  if (!d) return "Hors ligne";
  const s = Math.floor((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return "Vu à l'instant";
  const m = Math.floor(s / 60);
  if (m < 60) return `Vu il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `Vu il y a ${h} h`;
  const j = Math.floor(h / 24);
  if (j === 1) return "Vu hier";
  if (j < 7) return `Vu il y a ${j} j`;
  return `Vu le ${new Date(d).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })}`;
};

const TASK_STATUT_LABEL = {
  a_faire: "À faire",
  en_cours: "En cours",
  termine: "Terminée",
  bloque: "Bloquée",
};
const TASK_PRIORITE_LABEL = {
  basse: "Basse",
  normale: "Normale",
  haute: "Haute",
  urgente: "Urgente",
};

const fmtDate = (d) =>
  d
    ? new Date(d).toLocaleDateString("fr-FR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      })
    : "—";

// Une tâche est en retard si sa deadline est passée et qu'elle n'est pas finie.
const enRetard = (t) =>
  !!t.deadline && t.statut !== "termine" && new Date(t.deadline) < new Date();

const AdminEquipeDetailScreen = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { userInfo } = useSelector((s) => s.auth);

  const { data: team, isLoading, error } = useGetTeamByIdQuery(id);
  const { data: users } = useGetAssignableUsersQuery();
  // Tâches de l'équipe (archivées comprises : la synthèse compte les terminées).
  const { data: tasks = [] } = useGetTasksQuery({ equipe: id });
  const [deleteTeam] = useDeleteTeamMutation();
  const [addMembers] = useAddTeamMembersMutation();
  const [removeMember] = useRemoveTeamMemberMutation();
  const [resetPassword, { isLoading: resetting }] =
    useResetTeamMemberPasswordMutation();
  const [updateTask] = useUpdateTaskMutation();
  const [updateTaskStatut] = useUpdateTaskStatutMutation();

  const { isOnline, statusOf } = usePresence();

  const [editOpen, setEditOpen] = useState(false);
  const [addValue, setAddValue] = useState("");
  // Mot de passe temporaire à afficher UNE fois ({ user, password }).
  const [resetInfo, setResetInfo] = useState(null);
  const [copied, setCopied] = useState(false);
  // Réassignation en cours : id de la tâche dépliée + sélection de membres.
  const [reassignId, setReassignId] = useState(null);
  const [reassignSel, setReassignSel] = useState([]);

  // Candidats à l'ajout : users du scope, pas déjà membres, pas le responsable.
  const candidates = useMemo(() => {
    if (!team) return [];
    const memberIds = new Set((team.membres || []).map((m) => m._id || m));
    const respId = team.responsable?._id || team.responsable;
    return (users || []).filter(
      (u) => !memberIds.has(u._id) && u._id !== respId,
    );
  }, [users, team]);

  // Synthèse des tâches (toutes, archivées comprises pour « terminées »).
  const synthese = useMemo(() => {
    const s = { a_faire: 0, en_cours: 0, bloque: 0, termine: 0, retard: 0 };
    for (const t of tasks) {
      if (s[t.statut] !== undefined) s[t.statut] += 1;
      if (enRetard(t)) s.retard += 1;
    }
    return s;
  }, [tasks]);

  // Tableau de travail : tâches non archivées, les retards d'abord.
  const tachesActives = useMemo(() => {
    const arr = tasks.filter((t) => !t.archive);
    arr.sort((a, b) => {
      const ra = enRetard(a) ? 0 : 1;
      const rb = enRetard(b) ? 0 : 1;
      if (ra !== rb) return ra - rb;
      const da = a.deadline ? new Date(a.deadline).getTime() : Infinity;
      const db = b.deadline ? new Date(b.deadline).getTime() : Infinity;
      return da - db;
    });
    return arr;
  }, [tasks]);

  const handleAdd = async (userId) => {
    if (!userId) return;
    try {
      await addMembers({ id: team._id, userIds: [userId] }).unwrap();
      setAddValue("");
    } catch (err) {
      alert(err?.data?.message || "Erreur lors de l'ajout");
    }
  };

  const handleRemove = async (userId) => {
    try {
      await removeMember({ id: team._id, userId }).unwrap();
    } catch (err) {
      alert(err?.data?.message || "Erreur lors du retrait");
    }
  };

  const handleDelete = async () => {
    if (window.confirm(`Supprimer l'équipe « ${team.nom} » ?`)) {
      try {
        await deleteTeam(team._id).unwrap();
        navigate("/admin/equipes");
      } catch (err) {
        alert(err?.data?.message || "Erreur lors de la suppression");
      }
    }
  };

  // Un responsable ne réinitialise que des comptes « user » ; un admin peut
  // aussi dépanner un responsable membre — jamais un admin, jamais soi-même
  // (mêmes gardes que le serveur, pour ne pas afficher un bouton voué au 403).
  const peutReinitialiser = (m) => {
    if (!m?._id || String(m._id) === String(userInfo?._id)) return false;
    if (m.role === "admin") return false;
    if (userInfo?.role !== "admin" && m.role !== "user") return false;
    return true;
  };

  const handleResetPassword = async (m) => {
    if (
      !window.confirm(
        `Réinitialiser le mot de passe de ${m.prenom} ${m.nom} ?\nSon mot de passe actuel ne fonctionnera plus.`,
      )
    )
      return;
    try {
      const res = await resetPassword({
        id: team._id,
        userId: m._id,
      }).unwrap();
      setCopied(false);
      setResetInfo({ user: m, password: res.password, email: res.email });
    } catch (err) {
      alert(err?.data?.message || "Réinitialisation impossible");
    }
  };

  const copierMotDePasse = async () => {
    try {
      await navigator.clipboard.writeText(resetInfo?.password || "");
      setCopied(true);
    } catch {
      /* clipboard indisponible (http) : l'utilisateur recopie à la main */
    }
  };

  const ouvrirReassign = (t) => {
    setReassignId(t._id);
    setReassignSel((t.assignes || []).map((a) => String(a._id || a)));
  };

  const toggleReassign = (userId) =>
    setReassignSel((prev) =>
      prev.includes(userId)
        ? prev.filter((x) => x !== userId)
        : [...prev, userId],
    );

  const validerReassign = async (t) => {
    if (reassignSel.length === 0) {
      alert("Au moins un assigné est requis");
      return;
    }
    try {
      await updateTask({ id: t._id, assignes: reassignSel }).unwrap();
      setReassignId(null);
    } catch (err) {
      alert(err?.data?.message || "Réassignation impossible");
    }
  };

  const changerStatut = async (t, statut) => {
    try {
      await updateTaskStatut({ id: t._id, statut }).unwrap();
    } catch (err) {
      alert(err?.data?.message || "Changement de statut impossible");
    }
  };

  if (isLoading) {
    return (
      <div className="admin-equipes eq-detail">
        <div className="eq-state">
          <div className="eq-spinner" />
          <p>Chargement…</p>
        </div>
      </div>
    );
  }

  if (error || !team) {
    return (
      <div className="admin-equipes eq-detail">
        <div className="eq-state error">
          <HiExclamationCircle />
          <p>Équipe introuvable{error?.data?.message ? ` : ${error.data.message}` : ""}.</p>
          <Link to="/admin/equipes" className="eq-btn-ghost">
            Retour aux équipes
          </Link>
        </div>
      </div>
    );
  }

  const membres = team.membres || [];

  return (
    <div className="admin-equipes eq-detail">
      <div className="eq-detail-topbar">
        <Link to="/admin/equipes" className="eq-back">
          <HiArrowLeft />
          <span>Équipes</span>
        </Link>
        <div className="eq-detail-topactions">
          <button className="eq-btn-ghost" onClick={() => setEditOpen(true)}>
            <HiPencil />
            <span>Modifier</span>
          </button>
          <button className="eq-btn-danger" onClick={handleDelete}>
            <HiTrash />
            <span>Supprimer</span>
          </button>
        </div>
      </div>

      {/* En-tête équipe */}
      <header className="eq-detail-head">
        <div className="eq-header-icon lg">
          <HiUserGroup />
        </div>
        <div className="eq-detail-headinfo">
          <div className="eq-detail-titlerow">
            <h1>{team.nom}</h1>
            <span className="eq-ent">{team.entreprise?.trigramme || "—"}</span>
          </div>
          {team.description ? (
            <p className="eq-detail-desc">{team.description}</p>
          ) : (
            <p className="eq-detail-desc muted">Aucune description.</p>
          )}
          <div className="eq-detail-meta">
            <span className="eq-chip">
              <HiOfficeBuilding />
              {team.entreprise?.nomComplet || "—"}
            </span>
            <span className="eq-chip">
              <HiUser />
              Responsable :{" "}
              {team.responsable
                ? `${team.responsable.prenom} ${team.responsable.nom}`
                : "—"}
            </span>
          </div>
        </div>
      </header>

      {/* Membres */}
      <section className="eq-members-card">
        <div className="eq-members-head">
          <h2>
            <HiUserGroup /> Membres
            <span className="eq-members-count">{membres.length}</span>
          </h2>
          <span className="eq-members-online">
            <i className="eq-dot s-actif" />
            {membres.reduce((n, m) => n + (isOnline(m._id) ? 1 : 0), 0)} en
            ligne
          </span>
        </div>

        {/* Ajout d'un membre */}
        <div className="eq-add">
          <HiUserAdd className="eq-add-icon" />
          <select
            className="eq-add-select"
            value={addValue}
            onChange={(e) => handleAdd(e.target.value)}
            disabled={candidates.length === 0}
          >
            <option value="">
              {candidates.length === 0
                ? "Aucun utilisateur disponible à ajouter"
                : "Ajouter un membre…"}
            </option>
            {candidates.map((u) => (
              <option key={u._id} value={u._id}>
                {u.prenom} {u.nom} ({u.email})
                {u.entreprises?.length ? ` — ${u.entreprises.join(", ")}` : ""}
              </option>
            ))}
          </select>
        </div>

        {membres.length === 0 ? (
          <div className="eq-members-empty">
            <HiSearch />
            <span>Aucun membre — ajoutez-en un ci-dessus.</span>
          </div>
        ) : (
          <ul className="eq-members-list">
            {membres.map((m) => {
              const online = isOnline(m._id);
              const st = statusOf(m._id);
              return (
                <li key={m._id || m} className="eq-member">
                  <span className="eq-member-avatar">
                    {initials(m)}
                    <i className={`eq-dot eq-dot-avatar s-${st}`} />
                  </span>
                  <div className="eq-member-info">
                    <span className="eq-member-name">
                      {m.prenom} {m.nom}
                      {m.isActive === false && (
                        <span className="eq-badge-off">Compte désactivé</span>
                      )}
                    </span>
                    {m.email && <span className="eq-member-mail">{m.email}</span>}
                    <span className={`eq-member-presence s-${st}`}>
                      {online ? STATUS_LABEL[st] : seenText(m.lastSeenAt)}
                    </span>
                  </div>
                  {peutReinitialiser(m) && (
                    <button
                      className="eq-member-key"
                      onClick={() => handleResetPassword(m)}
                      disabled={resetting}
                      title="Réinitialiser le mot de passe"
                    >
                      <HiKey />
                    </button>
                  )}
                  <button
                    className="eq-member-remove"
                    onClick={() => handleRemove(m._id || m)}
                    title="Retirer de l'équipe"
                  >
                    <HiX />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Tâches de l'équipe : synthèse + réassignation rapide */}
      <section className="eq-members-card eq-tasks-card">
        <div className="eq-members-head">
          <h2>
            <HiClipboardList /> Tâches de l'équipe
            <span className="eq-members-count">{tasks.length}</span>
          </h2>
        </div>

        <div className="eq-tasks-synth">
          <span className="eq-synth-chip st-a_faire">
            {synthese.a_faire} à faire
          </span>
          <span className="eq-synth-chip st-en_cours">
            {synthese.en_cours} en cours
          </span>
          <span className="eq-synth-chip st-bloque">
            {synthese.bloque} bloquée{synthese.bloque > 1 ? "s" : ""}
          </span>
          <span className="eq-synth-chip st-retard">
            {synthese.retard} en retard
          </span>
          <span className="eq-synth-chip st-termine">
            {synthese.termine} terminée{synthese.termine > 1 ? "s" : ""}
          </span>
        </div>

        {tachesActives.length === 0 ? (
          <div className="eq-members-empty">
            <HiClipboardList />
            <span>Aucune tâche en cours pour cette équipe.</span>
          </div>
        ) : (
          <div className="eq-tasks-list">
            {tachesActives.map((t) => {
              const retard = enRetard(t);
              const assignesNoms = (t.assignes || [])
                .map((a) => `${a.prenom || ""} ${a.nom || ""}`.trim())
                .filter(Boolean)
                .join(", ");
              return (
                <div
                  key={t._id}
                  className={`eq-task ${retard ? "retard" : ""}`}
                >
                  <div className="eq-task-row">
                    <div className="eq-task-main">
                      <span className="eq-task-title">{t.titre}</span>
                      <span className="eq-task-meta">
                        <span className={`eq-task-prio p-${t.priorite}`}>
                          {TASK_PRIORITE_LABEL[t.priorite] || t.priorite}
                        </span>
                        <span className={`eq-task-deadline ${retard ? "retard" : ""}`}>
                          Échéance : {fmtDate(t.deadline)}
                          {retard ? " — EN RETARD" : ""}
                        </span>
                      </span>
                      <span className="eq-task-assignes">
                        Assignée à : {assignesNoms || "—"}
                      </span>
                    </div>
                    <div className="eq-task-actions">
                      <select
                        className="eq-task-statut"
                        value={t.statut}
                        onChange={(e) => changerStatut(t, e.target.value)}
                        title="Changer le statut"
                      >
                        {Object.entries(TASK_STATUT_LABEL).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                      <button
                        className="eq-btn-ghost"
                        onClick={() =>
                          reassignId === t._id
                            ? setReassignId(null)
                            : ouvrirReassign(t)
                        }
                      >
                        Réassigner
                      </button>
                    </div>
                  </div>

                  {reassignId === t._id && (
                    <div className="eq-task-reassign">
                      {membres.length === 0 ? (
                        <span className="eq-member-mail">
                          Aucun membre dans l'équipe.
                        </span>
                      ) : (
                        membres.map((m) => (
                          <label key={m._id} className="eq-reassign-opt">
                            <input
                              type="checkbox"
                              checked={reassignSel.includes(String(m._id))}
                              onChange={() => toggleReassign(String(m._id))}
                            />
                            <span>
                              {m.prenom} {m.nom}
                            </span>
                          </label>
                        ))
                      )}
                      <div className="eq-reassign-actions">
                        <button
                          className="eq-btn-ghost"
                          onClick={() => setReassignId(null)}
                        >
                          Annuler
                        </button>
                        <button
                          className="eq-btn-primary"
                          onClick={() => validerReassign(t)}
                          disabled={reassignSel.length === 0}
                        >
                          Valider
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {editOpen && (
        <EquipeModal team={team} onClose={() => setEditOpen(false)} />
      )}

      {/* Mot de passe temporaire — affiché UNE seule fois. */}
      {resetInfo && (
        // modal-content = habillage standard des modales, + nos retouches.
        <Modal
          onClose={() => setResetInfo(null)}
          contentClassName="modal-content eq-reset-modal"
        >
          <h2>
            <HiKey /> Mot de passe réinitialisé
          </h2>
          <p>
            Nouveau mot de passe de{" "}
            <strong>
              {resetInfo.user.prenom} {resetInfo.user.nom}
            </strong>{" "}
            ({resetInfo.email}) :
          </p>
          <div className="eq-reset-pass">
            <code>{resetInfo.password}</code>
            <button
              className="eq-btn-ghost"
              onClick={copierMotDePasse}
              title="Copier"
            >
              {copied ? <HiCheck /> : <HiClipboardCopy />}
              <span>{copied ? "Copié" : "Copier"}</span>
            </button>
          </div>
          <p className="eq-reset-note">
            Transmettez-le au membre : il ne sera plus jamais affiché. Il pourra
            ensuite le changer depuis « Mon profil ».
          </p>
          <div className="eq-reassign-actions">
            <button
              className="eq-btn-primary"
              onClick={() => setResetInfo(null)}
            >
              Fermer
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
};

export default AdminEquipeDetailScreen;
