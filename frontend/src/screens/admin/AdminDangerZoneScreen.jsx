// ─────────────────────────────────────────────────────────────────────────────
// DANGER — DÉTAIL DES BIPAGES D'UNE ZONE (16/12/2026, demande client).
// Ouvert depuis l'écran Danger en cliquant le CODE d'une zone de la section
// « Comptages par zone » : tous les bipages collecteur de la zone (session
// active), chacun avec TOUTES ses lignes dépliées, et des actions LIGNE PAR
// LIGNE — supprimer (irréversible), mettre à 0 / rétablir (réversible,
// quantité d'origine conservée). Mêmes routes serveur que le déroulé de
// l'écran Danger (`lignes-action`, superAdmin) : la zone est recomposée côté
// serveur (.dat réécrit, fiche repassée « À imprimer » sans impression auto).
//
// Même règle que l'écran Danger : SUPER-admin exclusivement (route sous
// <SuperAdminRoute>, pas d'entrée de menu — on y arrive par le code de zone),
// et chaque action exige de RETAPER le code de la zone.
// ─────────────────────────────────────────────────────────────────────────────
import { useMemo, useState } from "react";
import { useParams, useSearchParams, Link } from "react-router-dom";
import { useSelector } from "react-redux";
import {
  HiShieldExclamation,
  HiTrash,
  HiExclamation,
  HiMinusCircle,
  HiReply,
  HiArrowLeft,
} from "react-icons/hi";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { isSuperAdminClient } from "../../config/adminModules";
import {
  useGetSuiviBipageQuery,
  useGetLignesBipageQuery,
  useLignesActionBipageMutation,
} from "../../slices/inventaireCollecteApiSlice";
import "./AdminDangerScreen.css";

const fmtDate = (d) => {
  if (!d) return "—";
  try {
    return new Date(d).toLocaleString("fr-FR", {
      dateStyle: "short",
      timeStyle: "short",
    });
  } catch {
    return "—";
  }
};

// Quantités au mètre : 3 décimales max, zéros de fin supprimés.
const fmtQte = (n) => {
  const v = Number(n) || 0;
  return v.toFixed(3).replace(/\.?0+$/, "") || "0";
};

// ── Un bipage de la zone : en-tête + TOUTES ses lignes, actions par ligne ──
const BipageBloc = ({ entrepriseId, bipage, occupe, demander, lancerAction }) => {
  const { data, isFetching } = useGetLignesBipageQuery({
    entrepriseId,
    id: bipage._id,
  });
  const lignes = data?.lignes || [];
  // Mêmes règles que le serveur : un bipage supprimé ou encore en cours sur
  // le collecteur reste en lecture seule.
  const actionsPossibles = !bipage.annulee && bipage.status === "exporte";

  const confirmerLigne = (ligne, action) => {
    const quoi =
      ligne.designation ||
      ligne.nart ||
      ligne.codeScanne ||
      `ligne ${ligne.n}`;
    const libelles = {
      supprimer: {
        titre: `Supprimer la ligne ${ligne.n} « ${quoi} » du bipage de « ${bipage.zoneCode} »`,
        pertes: [
          `la ligne (qté ${fmtQte(ligne.quantite)}) est retirée du comptage, du détail et des écarts`,
          "le reste du bipage est conservé, la zone est recomposée (fiche à réimprimer)",
        ],
      },
      zero: {
        titre: `Mettre à 0 la ligne ${ligne.n} « ${quoi} » du bipage de « ${bipage.zoneCode} »`,
        intro:
          "Action RÉVERSIBLE (la quantité d'origine est conservée) — elle va :",
        pertes: [
          "garder la ligne visible avec une quantité NULLE",
          "recomposer la zone et régénérer sa fiche (à réimprimer)",
        ],
        verbe: "Mettre à 0",
        reversible: true,
      },
      retablir: {
        titre: `Rétablir la ligne ${ligne.n} « ${quoi} » du bipage de « ${bipage.zoneCode} »`,
        intro: "Action RÉVERSIBLE — elle va :",
        pertes: [
          `rétablir la quantité d'origine (${fmtQte(ligne.quantiteOrigine)})`,
          "recomposer la zone et régénérer sa fiche (à réimprimer)",
        ],
        verbe: "Rétablir la quantité",
        reversible: true,
      },
    };
    demander({
      ...libelles[action],
      mot: bipage.zoneCode,
      action: () => lancerAction(bipage, ligne, action),
    });
  };

  return (
    <div className="dz-bloc-bipage">
      <div className="dz-bloc-head">
        <span
          className={`dz-prov dz-prov-bipage${
            bipage.estComplement ? " dz-prov-ajout" : ""
          }`}
        >
          {bipage.estComplement ? "Ajout collecteur" : "Bipage collecteur"}
        </span>
        {bipage.annulee && <span className="dz-badge-annule">supprimé</span>}
        {bipage.status !== "exporte" && !bipage.annulee && (
          <span className="dz-badge-annule">en cours</span>
        )}
        {bipage.miseAZero && !bipage.annulee && (
          <span className="dz-badge-zero">mis à 0</span>
        )}
        <span className="dz-bloc-meta">
          {bipage.agent?.nom || "Agent inconnu"} · {fmtDate(bipage.finAt || bipage.debutAt)}{" "}
          · {bipage.totalArticles ?? 0} article
          {(bipage.totalArticles ?? 0) > 1 ? "s" : ""} ·{" "}
          {fmtQte(bipage.totalQuantite ?? 0)} unité
          {Math.abs(bipage.totalQuantite ?? 0) > 1 ? "s" : ""}
        </span>
      </div>
      {!actionsPossibles && (
        <p className="dz-vide">
          {bipage.annulee
            ? "Bipage supprimé : lignes en lecture seule."
            : "Bipage encore en cours sur le collecteur : lignes en lecture seule jusqu'au dépôt."}
        </p>
      )}
      {isFetching && !data ? (
        <p className="dz-vide">Chargement des lignes…</p>
      ) : !lignes.length ? (
        <p className="dz-vide">Ce bipage n'a aucune ligne.</p>
      ) : (
        <table className="dz-table dz-table-lignes">
          <thead>
            <tr>
              <th>NL</th>
              <th>Code bipé</th>
              <th>NART</th>
              <th>Désignation</th>
              <th>Qté</th>
              <th>Heure</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {lignes.map((l) => (
              <tr
                key={l._id}
                className={l.quantiteOrigine !== null ? "dz-ligne-zero" : ""}
              >
                <td>{l.n}</td>
                <td className="dz-fichier">{l.codeScanne || l.gencod || "—"}</td>
                <td className="dz-fichier">{l.nart || "—"}</td>
                <td>
                  {l.designation || (l.isUnknown ? "Article non trouvé" : "—")}
                </td>
                <td>
                  {fmtQte(l.quantite)}
                  {l.quantiteOrigine !== null && (
                    <span
                      className="dz-badge-zero"
                      title="Ligne mise à 0 — réversible via « Rétablir »"
                    >
                      origine {fmtQte(l.quantiteOrigine)}
                    </span>
                  )}
                </td>
                <td>
                  {l.scannedAt
                    ? new Date(l.scannedAt).toLocaleTimeString("fr-FR", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "—"}
                </td>
                <td className="dz-cell-actions">
                  {actionsPossibles && (
                    <>
                      {l.quantiteOrigine !== null ? (
                        <button
                          type="button"
                          className="dz-btn-mini dz-btn-mini-retablir"
                          title="Rétablir la quantité d'origine de cette ligne"
                          disabled={occupe}
                          onClick={() => confirmerLigne(l, "retablir")}
                        >
                          <HiReply aria-hidden="true" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="dz-btn-mini dz-btn-mini-warn"
                          title="Mettre cette ligne à 0 (réversible : la quantité d'origine est conservée)"
                          disabled={occupe}
                          onClick={() => confirmerLigne(l, "zero")}
                        >
                          <HiMinusCircle aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        className="dz-btn-mini"
                        title="Supprimer cette ligne (le reste du bipage est conservé)"
                        disabled={occupe}
                        onClick={() => confirmerLigne(l, "supprimer")}
                      >
                        <HiTrash aria-hidden="true" />
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

const AdminDangerZoneScreen = () => {
  const { zoneCode } = useParams();
  const [searchParams] = useSearchParams();
  const zoneType = searchParams.get("type") || "";
  const { userInfo } = useSelector((state) => state.auth);
  const entrepriseId = useSelector(selectGlobalEntrepriseId) || "";

  // Suivi bipage de la SESSION ACTIVE (défaut du serveur) — on ne garde que
  // les bipages de CETTE zone (code + type, même clé que l'écran Danger).
  const { data: suiviData, isLoading } = useGetSuiviBipageQuery(
    { entrepriseId },
    { skip: !entrepriseId },
  );
  const [lignesAction, { isLoading: actionEnCours }] =
    useLignesActionBipageMutation();
  const occupe = actionEnCours;

  const bipages = useMemo(
    () =>
      (suiviData?.bipages || [])
        .filter(
          (b) =>
            b.zoneCode === zoneCode && (b.zoneType || "") === zoneType,
        )
        .sort(
          (a, b) =>
            new Date(a.finAt || a.debutAt || 0) -
            new Date(b.finAt || b.debutAt || 0),
        ),
    [suiviData, zoneCode, zoneType],
  );
  const zoneLibelle = bipages.find((b) => b.zoneLibelle)?.zoneLibelle || "";

  // ── Confirmation : même modale que l'écran Danger (mot à RETAPER) ──────
  const [confirmation, setConfirmation] = useState(null);
  const [saisie, setSaisie] = useState("");
  const [message, setMessage] = useState(null); // { type: "ok"|"err", texte }

  const demander = (conf) => {
    setSaisie("");
    setMessage(null);
    setConfirmation(conf);
  };
  const fermer = () => {
    setConfirmation(null);
    setSaisie("");
  };
  const executer = async () => {
    if (!confirmation) return;
    if (saisie.trim().toUpperCase() !== confirmation.mot.toUpperCase()) return;
    try {
      await confirmation.action();
      setMessage({ type: "ok", texte: `${confirmation.titre} : fait.` });
    } catch (e) {
      setMessage({
        type: "err",
        texte: e?.data?.message || e?.error || "L'action a échoué.",
      });
    }
    fermer();
  };

  const lancerAction = async (bipage, ligne, action) => {
    await lignesAction({
      entrepriseId,
      id: bipage._id,
      ligneIds: [ligne._id],
      action,
    }).unwrap();
  };

  // Ceinture-bretelles : la route <SuperAdminRoute> empêche déjà d'arriver ici.
  if (!isSuperAdminClient(userInfo)) {
    return (
      <div className="dz-screen">
        <p className="dz-interdit">
          Écran réservé aux super-administrateurs (accès à toutes les
          entreprises).
        </p>
      </div>
    );
  }

  return (
    <div className="dz-screen">
      <header className="dz-entete">
        <Link to="/admin/danger" className="dz-retour">
          <HiArrowLeft aria-hidden="true" /> Retour à la zone de danger
        </Link>
        <h1>
          <HiShieldExclamation aria-hidden="true" /> Danger — Bipages de la zone
          « {zoneCode} »{zoneType ? ` (${zoneType})` : ""}
        </h1>
        <p className="dz-sous-titre">
          {zoneLibelle ? (
            <>
              {zoneLibelle} —{" "}
            </>
          ) : null}
          Tous les bipages collecteur de cette zone pour l'inventaire actif,
          lignes dépliées. Supprimer une ligne est{" "}
          <strong>irréversible</strong> et recompose la zone (fiche à
          réimprimer) ; la mise à 0 est réversible. Chaque action exige de
          retaper le code de la zone.
        </p>
        {!entrepriseId && (
          <p className="dz-vide">
            Sélectionnez une société dans l'en-tête pour commencer.
          </p>
        )}
        {message && (
          <p className={`dz-message dz-message-${message.type}`}>
            {message.texte}
          </p>
        )}
      </header>

      {entrepriseId &&
        (isLoading ? (
          <p className="dz-vide">Chargement des bipages…</p>
        ) : !bipages.length ? (
          <p className="dz-vide">
            Aucun bipage collecteur sur cette zone pour l'inventaire actif.
          </p>
        ) : (
          bipages.map((b) => (
            <BipageBloc
              key={b._id}
              entrepriseId={entrepriseId}
              bipage={b}
              occupe={occupe}
              demander={demander}
              lancerAction={lancerAction}
            />
          ))
        ))}

      {/* ── Modale de confirmation (mot à retaper) ───────────────────── */}
      {confirmation && (
        <div className="dz-backdrop" role="presentation" onClick={fermer}>
          <div
            className="dz-modale"
            role="dialog"
            aria-modal="true"
            aria-label={confirmation.titre}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="dz-modale-titre">
              <HiExclamation aria-hidden="true" /> {confirmation.titre}
            </h3>
            <span
              className={`dz-pill ${
                confirmation.reversible ? "dz-pill-warn" : "dz-pill-danger"
              } dz-modale-pill`}
            >
              {confirmation.reversible
                ? "action réversible"
                : "action irréversible"}
            </span>
            <p>
              {confirmation.intro || "Cette action va supprimer définitivement :"}
            </p>
            <ul>
              {confirmation.pertes.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <label className="dz-modale-label" htmlFor="dz-mot">
              Pour confirmer, tapez <strong>{confirmation.mot}</strong> :
            </label>
            <input
              id="dz-mot"
              className="dz-modale-input"
              value={saisie}
              onChange={(e) => setSaisie(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !occupe) executer();
                if (e.key === "Escape") fermer();
              }}
              autoFocus
              autoComplete="off"
            />
            <div className="dz-modale-actions">
              <button type="button" className="dz-btn-retour" onClick={fermer}>
                Retour
              </button>
              <button
                type="button"
                className={
                  confirmation.reversible ? "dz-btn-warn" : "dz-btn-danger"
                }
                disabled={
                  occupe ||
                  saisie.trim().toUpperCase() !==
                    confirmation.mot.toUpperCase()
                }
                onClick={executer}
              >
                {confirmation.reversible ? (
                  <HiMinusCircle aria-hidden="true" />
                ) : (
                  <HiTrash aria-hidden="true" />
                )}{" "}
                {confirmation.verbe || "Supprimer définitivement"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminDangerZoneScreen;
