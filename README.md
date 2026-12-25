# SafeChild

Proyecto para optar al título de Ingeniero en informática, Instituto Profesional Santo Tomas

## Autor ✒️

Claudio Pavié - [@cpavie](https://github.com/cpavie)

## Tecnologias usadas 🛠️

* [Angular](https://angular.io/)
* [Ionic](https://ionicframework.com/)
* [Cloud Firestore](https://firebase.google.com/docs/firestore?hl=es)
* [Firebase Hosting](https://firebase.google.com/docs/hosting?hl=es)
* [Leaflet](https://leafletjs.com/)
* [API OpenStreetMap](https://wiki.openstreetmap.org/wiki/Develop)

## Compilar para Android 📱

Requiere Node 20 o superior, JDK 21 y el SDK de Android (plataforma 35).

```bash
npm ci
npm run build -- --configuration production
npx cap sync android
cd android && ./gradlew assembleDebug
```

El APK queda en `android/app/build/outputs/apk/debug/app-debug.apk`. Usa la base de datos de producción (ver `src/environments`).
