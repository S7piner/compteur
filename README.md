# On est combien ?

Un lien, un bouton : chaque personne appuie une seule fois, indique sa ville, et tout le monde voit en direct combien on est et quelle ville est la plus nombreuse.

Conçu et réalisé par **JSV Communication**, *Ensemble visons loin*.

## Fonctionnalités

- Compteur en direct, une seule participation par navigateur (cookie et mémoire du navigateur)
- Classement des villes : podium, tableau complet, part du total, arrivées de la dernière heure, recherche
- Notifications en direct (« +1 pour Cotonou ! », « Parakou passe devant Porto-Novo ! »)
- Partage WhatsApp, menu de partage du téléphone, copie du message
- Adapté aux téléphones, chiffres lisibles même au-delà du million

## Lancer en local

Il faut Node.js 18 ou plus récent. Aucune dépendance à installer.

```bash
node server.js
```

Puis ouvrir http://localhost:3000 (compteur) et http://localhost:3000/classement.

Pour redémarrer automatiquement à chaque modification :

```bash
node --watch server.js
```

## Réglages (variables d'environnement)

| Variable    | Rôle                                             | Défaut        |
|-------------|--------------------------------------------------|---------------|
| `PORT`      | Port du serveur                                  | `3000`        |
| `DATA_FILE` | Fichier où sont enregistrés les participants     | `./data.json` |
| `ADMIN_KEY` | Clé pour remettre le compteur à zéro             | désactivé     |

Remise à zéro : `POST /api/reset?key=VOTRE_CLE`

## Mise en ligne

Le site a besoin d'un serveur Node.js qui tourne en continu : **GitHub Pages ne suffit pas**. Hébergeurs possibles : Render, Railway, Fly.io ou un VPS.

- Commande de démarrage : `npm start`
- Prévoir un disque persistant pour `data.json`, sinon les participants sont perdus au redémarrage.

## Structure

```
server.js              serveur HTTP, API et direct (Server-Sent Events)
public/index.html      page du compteur
public/classement.html page du classement
public/common.css      styles communs (identité JSV Communication)
public/common.js       outils communs : direct, notifications, confettis, partage, pied de page
```
