import { Component, NgZone, OnDestroy } from "@angular/core";
import * as Leaflet from "leaflet";
import { Geolocation, Geoposition } from "@awesome-cordova-plugins/geolocation/ngx";
import { DatosService } from "src/app/servicios/datos.service";
import { AngularFirestore } from "@angular/fire/compat/firestore";
import { Router } from "@angular/router";
import {
  AlertController,
  ModalController,
  Platform,
  ToastController,
} from "@ionic/angular";
import { AngularFireAuth } from "@angular/fire/compat/auth";
import { Subscription } from "rxjs";
import { auditTime, filter } from "rxjs/operators";
import { AyudaPage } from "src/app/ayuda/ayuda.page";
import { ALU_ESTADO } from "src/app/models/safechild.models";

// Sin conexion Firestore no rechaza la escritura: la deja en cola y la
// promesa queda pendiente. Pasado este plazo se le explica al conductor
// por que el alumno sigue en la lista.
export const AVISO_GUARDADO_LENTO_MS = 8000;

@Component({
  selector: "app-rastreo-conductor",
  templateUrl: "./rastreo-conductor.page.html",
  styleUrls: ["./rastreo-conductor.page.scss"],
})
export class RastreoConductorPage implements OnDestroy {
  uid: string;
  map: Leaflet.Map;
  lat: number;
  lon: number;
  bind: Array<any> = [];
  ids_alumnos: Array<any> = [];
  nombres_alumnos: Array<any> = [];
  sub: Subscription;
  layerGroup: any;
  private subAtras: Subscription;
  // Alumnos cuyo cambio de estado todavia no confirma Firestore.
  guardando = new Set<string>();
  cerrandoRuta = false;
  private popstateHandler = () => {
    this.avisarRutaEnCurso();
    history.pushState(null, null, window.location.pathname);
  };

  // alert() bloqueaba el hilo de JS (y con el, cualquier herramienta
  // que dependa de ejecutar script en la pagina) hasta que el usuario lo
  // cerraba. El toast informa sin bloquear.
  private avisarRutaEnCurso() {
    this.toastController
      .create({
        message: "Para salir, primero finalice la ruta",
        duration: 2500,
        color: "warning",
      })
      .then((toast) => toast.present());
  }

  constructor(
    private geolocation: Geolocation,
    public dataService: DatosService,
    public db: AngularFirestore,
    public router: Router,
    public toastController: ToastController,
    public AFA: AngularFireAuth,
    public alertController: AlertController,
    private modalController: ModalController,
    private platform: Platform,
    // Las respuestas de Firestore pueden llegar fuera de la zona de
    // Angular (ver getInfo() en inicio-conductor).
    private zone: NgZone
  ) {}

  /*
   * El seguimiento arranca en ionViewWillEnter, no en ngOnInit, porque
   * esta pagina es una tab: Ionic mantiene vivo su componente al salir,
   * asi que ngOnInit corre una sola vez en toda la sesion. Al terminar
   * una ruta y comenzar otra, ngOnInit no volveria a ejecutarse y la
   * pantalla quedaria con el mapa y la lista de la ruta anterior.
   *
   * El flag evita re-inicializar al volver de otra tab en mitad de una
   * ruta, que tambien dispara ionViewWillEnter.
   */
  private seguimientoActivo = false;

  ionViewWillEnter() {
    if (!this.seguimientoActivo) {
      this.iniciarSeguimiento();
    }
  }


  private iniciarSeguimiento() {
    this.seguimientoActivo = true;
    window.addEventListener("popstate", this.popstateHandler, false);
    // El boton Atras de Android no genera popstate. Prioridad 10: por
    // encima de minimizar la app (app.component) y por debajo de cerrar
    // un modal o dialogo (100, de Ionic).
    this.subAtras = this.platform.backButton.subscribeWithPriority(10, () =>
      this.avisarRutaEnCurso()
    );
    // Antes de pedir el GPS y no en su respuesta: si el conductor negaba
    // el permiso, la pantalla mostraba "0 alumnos a bordo" y dejaba
    // finalizar la ruta con alumnos todavia arriba.
    this.nombres_alumnos = this.dataService.getNombresAlumnos();
    this.ids_alumnos = this.dataService.getIdsAlumnos();
    // El id del documento conductor/{uid} ES el uid de Firebase Auth
    // (ver firestore.rules), no un campo id_conductor dentro del doc
    // (ese campo no existe). Se guarda aparte para los updates propios
    // de con_estado en liberarRuta().
    this.AFA.currentUser.then((user) => {
      if (user) {
        this.uid = user.uid;
      }
    });
    this.ubicar();
  }

  private ubicar() {
    // Con timeout: sin el, un telefono que no logra fijar posicion deja
    // la promesa pendiente para siempre y nunca se avisa.
    this.geolocation.getCurrentPosition({ timeout: 20000 }).then(
      (resp) => {
        // La ruta pudo terminar mientras se esperaba la posicion, o haber
        // empezado otra que ya creo su mapa.
        if (!this.seguimientoActivo || this.map) {
          return;
        }
        this.lat = resp.coords.latitude;
        this.lon = resp.coords.longitude;
        this.db
          .collection("furgon")
          .doc(this.dataService.getDataConductor().id_furgon)
          .update({
            fur_coordenadas: [this.lat, this.lon],
          })
          .catch(() => this.avisarErrorTracking());
        this.leafletMap();

        // watchPosition emite cuando el GPS reporta una posicion nueva
        // (evento), no cada X segundos aunque el furgon este detenido.
        // auditTime acota las escrituras a Firestore a como maximo una
        // cada 5s aunque el GPS emita mas seguido.
        this.sub = this.geolocation
          .watchPosition({ enableHighAccuracy: true })
          .pipe(
            filter((pos): pos is Geoposition => !!(pos as Geoposition).coords),
            auditTime(5000)
          )
          .subscribe((pos: Geoposition) => {
            this.lat = pos.coords.latitude;
            this.lon = pos.coords.longitude;
            this.db
              .collection("furgon")
              .doc(this.dataService.getDataConductor().id_furgon)
              .update({
                fur_coordenadas: [this.lat, this.lon],
              })
              .catch(() => this.avisarErrorTracking());
            this.map.flyTo([this.lat, this.lon], 17);

            var myIcon = Leaflet.icon({
              iconUrl: "../../assets/icon/iconmap.png",
              iconSize: [38, 95],
              iconAnchor: [22, 94],
            });
            if (this.layerGroup != undefined) {
              this.layerGroup.clearLayers();
            }

            this.layerGroup = Leaflet.layerGroup().addTo(this.map);

            Leaflet.marker([this.lat, this.lon], { icon: myIcon }).addTo(
              this.layerGroup
            );
          });
      },
      () => this.avisarSinUbicacion()
    );
  }

  private toastSinUbicacion: HTMLIonToastElement;

  // Sin permiso (o con ubicacion solo "aproximada" en Android 12+, que el
  // plugin trata como negada) no se transmite nada: el conductor tiene
  // que saberlo, y poder reintentar tras activarlo en los ajustes.
  private async avisarSinUbicacion() {
    if (!this.seguimientoActivo) {
      return;
    }
    const toast = await this.toastController.create({
      header: "No se está transmitiendo la ubicación",
      message:
        "Active el GPS y permita la ubicación precisa para esta aplicación.",
      position: "top",
      color: "danger",
      buttons: [{ text: "Reintentar", handler: () => this.ubicar() }],
    });
    // La ruta pudo terminar mientras se creaba el aviso.
    if (!this.seguimientoActivo) {
      return;
    }
    this.toastSinUbicacion = toast;
    toast.present();
  }

  private mostrandoErrorTracking = false;

  // Si falla la escritura de fur_coordenadas (p.ej. sin conexion), el
  // conductor no tenia forma de saber que dejo de transmitir su
  // ubicacion mientras los apoderados ven el furgon "congelado". El
  // flag evita apilar un toast por cada intento fallido cada 5s.
  private async avisarErrorTracking() {
    if (this.mostrandoErrorTracking) {
      return;
    }
    this.mostrandoErrorTracking = true;
    const toast = await this.toastController.create({
      header: "Sin conexión: no se está transmitiendo la ubicación",
      duration: 4000,
      position: "top",
      color: "danger",
    });
    toast.onWillDismiss().then(() => (this.mostrandoErrorTracking = false));
    toast.present();
  }

  leafletMap() {
    // Sin los botones +/- de Leaflet: quedan bajo la tarjeta de vidrio
    // que flota sobre el mapa, y en telefono el zoom se hace con pinza.
    this.map = Leaflet.map("map1", { zoomControl: false }).setView(
      [this.lat, this.lon],
      17
    );
    Leaflet.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      // Las teselas son de openstreetmap.org: la atribucion a Mapbox
      // que habia aqui citaba a un proveedor que no se usa.
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(this.map);

    var myIcon = Leaflet.icon({
      iconUrl: "../../assets/icon/iconmap.png",
      iconSize: [38, 95],
      iconAnchor: [22, 94],
    });
    this.layerGroup = Leaflet.layerGroup().addTo(this.map);
    Leaflet.marker([this.lat, this.lon], { icon: myIcon }).addTo(
      this.layerGroup
    );

    // El mapa ya no vive en una tarjeta de alto fijo: ocupa el hueco que
    // deja la hoja inferior. Leaflet mide el contenedor al crearse, asi
    // que si el layout todavia no asento se queda con un alto de 0.
    setTimeout(() => this.map && this.map.invalidateSize(), 0);
  }

  // Los handler de los alert llevan llaves para no devolver la promesa:
  // Ionic la esperaria antes de cerrar el dialogo, y sin conexion
  // quedaria abierto indefinidamente.
  async finalizarRutaAlum(bind) {
    const alert = await this.alertController.create({
      header: "¿Llego a su destino el alumno seleccionado?",
      buttons: [
        {
          text: "Cancelar",
          role: "cancel",
          handler: (a) => {},
        },
        {
          text: "Confirmar",
          handler: (b) => {
            this.sacarDeRuta(bind, ALU_ESTADO.FUERA);
          },
        },
      ],
    });
    await alert.present();
  }

  /*
   * Sin esto no habia forma de cerrar una ruta si un alumno
   * seleccionado nunca subia: la unica salida era pulsar "Bajar", que
   * lo marca como entregado y le avisa al apoderado que su hijo llego a
   * destino. Un aviso falso sobre un niño que no viajo.
   *
   * Se avisa en el propio dialogo de que el apoderado va a recibir la
   * notificacion, porque es una accion que se ve desde el otro lado y
   * no tiene deshacer.
   */
  async marcarNoAbordo(bind) {
    const index = this.ids_alumnos.indexOf(bind);
    const nombre = index > -1 ? this.nombres_alumnos[index] : "el alumno";
    const alert = await this.alertController.create({
      header: "¿El alumno no subio al furgon?",
      message: `Se sacara a ${nombre} de la ruta y se le avisara a su apoderado que no abordo. Esta accion no se puede deshacer.`,
      buttons: [
        {
          text: "Cancelar",
          role: "cancel",
          handler: (a) => {},
        },
        {
          text: "Confirmar",
          handler: (b) => {
            this.sacarDeRuta(bind, ALU_ESTADO.NO_ABORDO);
          },
        },
      ],
    });
    await alert.present();
  }

  // Camino comun de "Bajar" y "No subio": lo unico que cambia entre los
  // dos es el alu_estado que queda escrito, que es justamente lo que
  // lee la app del apoderado para decidir que mensaje mostrar.
  //
  // El alumno sale de la lista solo cuando Firestore confirma el
  // cambio: si se quitara antes y el guardado fallara, el apoderado no
  // recibiria el aviso y el conductor no tendria como reintentar.
  private async sacarDeRuta(bind: string, estado: number) {
    if (this.guardando.has(bind)) {
      return;
    }
    this.guardando.add(bind);
    try {
      await this.esperarGuardado(
        this.db.collection("alumno").doc(bind).update({ alu_estado: estado })
      );
      this.zone.run(() => {
        this.guardando.delete(bind);
        this.quitarDeLaLista(bind);
      });
    } catch {
      const index = this.ids_alumnos.indexOf(bind);
      const nombre = index > -1 ? this.nombres_alumnos[index] : "El alumno";
      this.zone.run(() => this.guardando.delete(bind));
      this.avisarGuardado(
        `No se pudo guardar el cambio. ${nombre} sigue en la lista y su apoderado no fue avisado. Intente de nuevo.`,
        "danger"
      );
      return;
    }
    if (!this.ids_alumnos.length) {
      await this.terminarRuta();
    }
  }

  // nombres_alumnos se recorta junto con ids_alumnos, en el mismo
  // indice: estan pareados por posicion (ver el *ngFor en el template),
  // asi que recortar solo uno desalinea los nombres mostrados con el
  // resto de alumnos.
  private quitarDeLaLista(bind: string) {
    const index = this.ids_alumnos.indexOf(bind);
    if (index > -1) {
      this.ids_alumnos = this.ids_alumnos.filter((_, i) => i !== index);
      this.nombres_alumnos = this.nombres_alumnos.filter((_, i) => i !== index);
    }
  }

  private async esperarGuardado(guardado: Promise<void>) {
    const aviso = setTimeout(
      () =>
        this.avisarGuardado(
          "El cambio todavía no se guarda. Se enviará cuando vuelva la conexión: no cierre la aplicación.",
          "warning"
        ),
      AVISO_GUARDADO_LENTO_MS
    );
    try {
      await guardado;
    } finally {
      clearTimeout(aviso);
    }
  }

  private async avisarGuardado(message: string, color: "danger" | "warning") {
    const toast = await this.toastController.create({
      message,
      duration: 5000,
      position: "top",
      color,
    });
    toast.present();
  }

  // El mapa sigue al furgon, pero el conductor puede haberlo arrastrado
  // para mirar el resto de la ruta: esto lo devuelve a su posicion sin
  // esperar la proxima lectura del GPS.
  recentrar() {
    if (this.map && this.lat != null && this.lon != null) {
      this.map.flyTo([this.lat, this.lon], 17);
    }
  }

  // Se llega aca cuando ya se bajo al ultimo alumno: la ruta termina
  // sola, sin que el conductor tenga que pulsar "Finalizar ruta". Los
  // alumnos ya quedaron fuera de ruta al sacarlos uno por uno, sea como
  // entregados o como "no abordo".
  private async terminarRuta() {
    if (!(await this.liberarRuta())) {
      return;
    }
    const toast = await this.toastController.create({
      header: "Ha finalizado la ruta con exito, felicitaciones!",
      duration: 4000,
      position: "middle",
    });
    toast.onWillDismiss().then(() => this.volverAlInicio());
    toast.present();
  }

  // La ruta no se puede cerrar con alumnos arriba (ver el comentario de
  // liberarRuta). El boton ya viene deshabilitado en ese caso; esto es
  // la segunda barrera, por si se lo alcanza por otro camino.
  get puedeFinalizar(): boolean {
    return this.ids_alumnos.length === 0 && !this.cerrandoRuta;
  }

  async finalizarRuta() {
    if (this.cerrandoRuta) {
      return;
    }
    if (!this.puedeFinalizar) {
      const toast = await this.toastController.create({
        message:
          "Baje a todos los alumnos antes de finalizar la ruta.",
        duration: 3000,
        color: "warning",
      });
      toast.present();
      return;
    }
    const alert = await this.alertController.create({
      header: "¿Desea finalizar la ruta?",
      message:
        "Se liberara el furgon y volvera al inicio para comenzar una ruta nueva. No se cerrara su sesion.",
      buttons: [
        {
          text: "Cancelar",
          role: "cancel",
          handler: (a) => {},
        },
        {
          text: "Confirmar",
          handler: (b) => {
            this.liberarRuta().then((ok) => ok && this.volverAlInicio());
          },
        },
      ],
    });
    await alert.present();
  }

  /*
   * Libera al conductor y al auxiliar. NO toca alu_estado: el estado de
   * un alumno solo cambia al sacarlo de la ruta uno por uno, con
   * "Bajar" (entregado) o "No subio".
   *
   * Antes finalizar la ruta ponia alu_estado 0 a todos los que
   * siguieran a bordo, y en la app del apoderado ese cambio dispara
   * "Su alumno llego a su destino" y lo saca del rastreo. Es decir:
   * cerrar la ruta con niños dentro del furgon le avisaba a cada
   * apoderado que su hijo ya habia llegado, y le cortaba el
   * seguimiento mientras el niño seguia viajando.
   *
   * batch en vez de updates independientes: si la app se cierra a mitad
   * de camino, o quedan ambos aplicados o ninguno, nunca un estado a
   * medias (conductor libre pero auxiliar todavia "en ruta").
   *
   * Devuelve si quedo guardado. Si falla, el conductor se queda en esta
   * pantalla con "Finalizar ruta" habilitado para reintentar: salir igual
   * dejaria al auxiliar marcado como en ruta. cerrandoRuta sigue en true
   * tras un cierre correcto, hasta volverAlInicio(), para no cerrar dos
   * veces la misma ruta.
   */
  private async liberarRuta(): Promise<boolean> {
    if (this.cerrandoRuta) {
      return false;
    }
    this.cerrandoRuta = true;
    try {
      const batch = this.db.firestore.batch();
      batch.update(
        this.db.collection("auxiliar").doc(this.dataService.getIdAuxiliar())
          .ref,
        { aux_estado: 0 }
      );
      batch.update(this.db.collection("conductor").doc(this.uid).ref, {
        con_estado: 0,
      });
      await this.esperarGuardado(batch.commit());
      return true;
    } catch {
      this.zone.run(() => (this.cerrandoRuta = false));
      this.avisarGuardado(
        'No se pudo cerrar la ruta. Pulse "Finalizar ruta" para intentar de nuevo.',
        "danger"
      );
      return false;
    }
  }

  /*
   * Terminar la ruta ya no cierra la sesion: el conductor vuelve al
   * inicio listo para comenzar otra.
   *
   * Se navega con el router en vez de recargar la pagina: una recarga
   * reconstruye toda la app y vuelve a bajar los datos del conductor
   * para nada, cuando basta con cambiar de pantalla.
   *
   * Como no hay recarga, el estado en memoria hay que soltarlo a mano:
   * el watchPosition y el mapa seguirian vivos, e InicioConductorGuard
   * bloquea el inicio mientras dataService todavia tenga alumnos.
   */
  private volverAlInicio() {
    this.detenerSeguimiento();
    this.cerrandoRuta = false;
    this.dataService.ids_alumnos = [];
    this.dataService.nombres_alumnos = [];
    this.ids_alumnos = [];
    this.nombres_alumnos = [];
    this.zone.run(() =>
      this.router.navigate(["/tabs-conductor/inicio-conductor"])
    );
  }

  private detenerSeguimiento() {
    this.seguimientoActivo = false;
    if (this.subAtras) {
      this.subAtras.unsubscribe();
      this.subAtras = undefined;
    }
    if (this.toastSinUbicacion) {
      this.toastSinUbicacion.dismiss();
      this.toastSinUbicacion = undefined;
    }
    if (this.sub) {
      this.sub.unsubscribe();
      this.sub = undefined;
    }
    window.removeEventListener("popstate", this.popstateHandler, false);
    if (this.map) {
      // remove() ademas libera el contenedor #map1, que sigue en el DOM
      // porque el componente no se destruye: sin esto, volver a entrar
      // fallaria con "Map container is already initialized".
      this.map.remove();
      this.map = undefined;
    }
    this.layerGroup = undefined;
  }

  ngOnDestroy() {
    this.detenerSeguimiento();
  }

  async ayuda() {
    const modal = await this.modalController.create({
      component: AyudaPage,
    });
    await modal.present();
  }
}
