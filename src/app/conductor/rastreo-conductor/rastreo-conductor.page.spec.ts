import { Geolocation } from '@awesome-cordova-plugins/geolocation/ngx';
import { ComponentFixture, TestBed, fakeAsync, flushMicrotasks, tick, waitForAsync } from '@angular/core/testing';
import { AngularFirestore } from '@angular/fire/compat/firestore';
import { Router } from '@angular/router';
import { AlertController, IonicModule, ToastController } from '@ionic/angular';
import { RouterTestingModule } from '@angular/router/testing';

import { ALU_ESTADO } from '../../models/safechild.models';
import { DatosService } from '../../servicios/datos.service';
import { proveedoresDePrueba } from '../../../testing/dobles-firebase';

import { AVISO_GUARDADO_LENTO_MS, RastreoConductorPage } from './rastreo-conductor.page';

describe('RastreoConductorPage', () => {
  let component: RastreoConductorPage;
  let fixture: ComponentFixture<RastreoConductorPage>;

  beforeEach(waitForAsync(() => {
    TestBed.configureTestingModule({
      declarations: [ RastreoConductorPage ],
      imports: [IonicModule.forRoot(), RouterTestingModule],
      providers: proveedoresDePrueba
    }).compileComponents();

    fixture = TestBed.createComponent(RastreoConductorPage);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }));

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // Con el permiso de ubicacion negado se mostraba "0 alumnos a bordo" y
  // se podia finalizar la ruta con alumnos arriba.
  it('sin ubicacion conserva los alumnos, no deja finalizar y avisa', async () => {
    const geolocation = TestBed.inject(Geolocation);
    spyOn(geolocation, 'getCurrentPosition').and.rejectWith({ code: 1 });
    const toast = jasmine.createSpyObj('toast', ['present', 'dismiss']);
    const crear = spyOn(component.toastController, 'create').and.resolveTo(toast);
    component.dataService.ids_alumnos = ['a1'];
    component.dataService.nombres_alumnos = ['Alumno Uno'];

    component.ionViewWillEnter();
    // El aviso encadena varias promesas: se espera a que se resuelvan.
    await new Promise((listo) => setTimeout(listo));

    expect(component.ids_alumnos).toEqual(['a1']);
    expect(component.puedeFinalizar).toBeFalse();
    expect(crear.calls.mostRecent().args[0].header).toContain('No se está transmitiendo');
    expect(toast.present).toHaveBeenCalled();
  });

  describe('cierre de ruta', () => {
    const INICIO = ['/tabs-conductor/inicio-conductor'];

    let dataService: DatosService;
    let update: jasmine.Spy;
    let batchUpdate: jasmine.Spy;
    let commit: jasmine.Spy;
    let navigate: jasmine.Spy;
    let toasts: any[];
    let alerta: any;
    let cerrarToast: () => void;

    beforeEach(() => {
      dataService = TestBed.inject(DatosService);
      dataService.setIdAuxiliar('aux1');
      component.uid = 'cond1';

      const db = TestBed.inject(AngularFirestore);
      update = jasmine.createSpy('update').and.resolveTo();
      spyOn(db, 'collection').and.callFake(((coleccion: string) => ({
        doc: (id: string) => ({
          ref: `${coleccion}/${id}`,
          update: (datos: any) => update(`${coleccion}/${id}`, datos),
        }),
      })) as any);
      batchUpdate = jasmine.createSpy('batch.update');
      commit = jasmine.createSpy('batch.commit').and.resolveTo();
      spyOnProperty(db, 'firestore', 'get').and.returnValue({
        batch: () => ({ update: batchUpdate, commit }),
      } as any);

      navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
      toasts = [];
      alerta = undefined;
      spyOn(TestBed.inject(ToastController), 'create').and.callFake((async (opciones: any) => {
        toasts.push(opciones);
        return {
          present: () => Promise.resolve(),
          onWillDismiss: () => new Promise<void>((resolve) => (cerrarToast = resolve)),
        };
      }) as any);
      spyOn(TestBed.inject(AlertController), 'create').and.callFake((async (opciones: any) => {
        alerta = opciones;
        return { present: () => Promise.resolve() };
      }) as any);
    });

    function enRuta(...ids: string[]) {
      dataService.ids_alumnos = ids;
      dataService.nombres_alumnos = ids.map((id) => `Nombre ${id}`);
      component.ids_alumnos = dataService.getIdsAlumnos();
      component.nombres_alumnos = dataService.getNombresAlumnos();
      fixture.detectChanges();
    }

    // Pulsa el boton real de la fila; `confirmar` hace lo mismo con el
    // dialogo que se abre.
    function pulsar(boton: string, fila = 0) {
      fixture.nativeElement.querySelectorAll(boton)[fila].click();
      flushMicrotasks();
    }

    function confirmar() {
      const devuelto = alerta.buttons.find((b: any) => b.text === 'Confirmar').handler();
      flushMicrotasks();
      return devuelto;
    }

    function pendiente() {
      let resolver: () => void;
      let rechazar: (e: Error) => void;
      const promesa = new Promise<void>((res, rej) => {
        resolver = res;
        rechazar = rej;
      });
      return { promesa, resolver, rechazar };
    }

    const errores = () => toasts.filter((t) => t.color === 'danger');

    [
      { accion: 'Bajar', boton: '.bajar-btn', estado: ALU_ESTADO.FUERA },
      { accion: 'No subió', boton: '.no-abordo-btn', estado: ALU_ESTADO.NO_ABORDO },
    ].forEach(({ accion, boton, estado }) => {
      describe(accion, () => {
        it('guarda el estado y quita solo a ese alumno', fakeAsync(() => {
          enRuta('al1', 'al2', 'al3');
          pulsar(boton, 1);
          expect(update).not.toHaveBeenCalled();
          confirmar();

          expect(update.calls.allArgs()).toEqual([['alumno/al2', { alu_estado: estado }]]);
          expect(component.ids_alumnos).toEqual(['al1', 'al3']);
          expect(component.nombres_alumnos).toEqual(['Nombre al1', 'Nombre al3']);
          expect(commit).not.toHaveBeenCalled();
          expect(toasts).toEqual([]);
        }));

        it('no quita al alumno hasta que se confirma el guardado', fakeAsync(() => {
          const guardado = pendiente();
          update.and.returnValue(guardado.promesa);
          enRuta('al1', 'al2');
          pulsar(boton);
          // Si el handler devolviera la promesa, Ionic dejaria el
          // dialogo abierto hasta que vuelva la conexion.
          expect(confirmar()).toBeUndefined();
          fixture.detectChanges();

          expect(component.ids_alumnos).toEqual(['al1', 'al2']);
          expect(fixture.nativeElement.textContent).toContain('Guardando…');
          expect(fixture.nativeElement.querySelectorAll(boton).length).toBe(1);

          guardado.resolver();
          flushMicrotasks();
          expect(component.ids_alumnos).toEqual(['al2']);
        }));

        it('si el guardado falla, mantiene al alumno, avisa y permite reintentar', fakeAsync(() => {
          update.and.rejectWith(new Error('permission-denied'));
          enRuta('al1');
          pulsar(boton);
          confirmar();
          fixture.detectChanges();

          expect(component.ids_alumnos).toEqual(['al1']);
          expect(component.nombres_alumnos).toEqual(['Nombre al1']);
          expect(errores().length).toBe(1);
          expect(errores()[0].message).toContain('Nombre al1 sigue en la lista');
          expect(commit).not.toHaveBeenCalled();
          expect(navigate).not.toHaveBeenCalled();

          update.and.resolveTo();
          pulsar(boton);
          confirmar();
          expect(component.ids_alumnos).toEqual([]);
          expect(commit).toHaveBeenCalledTimes(1);
        }));
      });
    });

    it('avisa si el guardado se demora, sin quitar al alumno', fakeAsync(() => {
      const guardado = pendiente();
      update.and.returnValue(guardado.promesa);
      enRuta('al1', 'al2');
      pulsar('.bajar-btn');
      confirmar();
      tick(AVISO_GUARDADO_LENTO_MS);

      expect(toasts.map((t) => t.color)).toEqual(['warning']);
      expect(component.ids_alumnos).toEqual(['al1', 'al2']);

      guardado.resolver();
      flushMicrotasks();
      expect(component.ids_alumnos).toEqual(['al2']);
    }));

    it('dos guardados a la vez quitan a cada alumno correcto', fakeAsync(() => {
      const primero = pendiente();
      const segundo = pendiente();
      update.and.returnValues(primero.promesa, segundo.promesa);
      enRuta('al1', 'al2', 'al3');
      component.finalizarRutaAlum('al1');
      flushMicrotasks();
      confirmar();
      component.marcarNoAbordo('al2');
      flushMicrotasks();
      confirmar();

      segundo.resolver();
      flushMicrotasks();
      expect(component.nombres_alumnos).toEqual(['Nombre al1', 'Nombre al3']);
      primero.rechazar(new Error('unavailable'));
      flushMicrotasks();
      expect(component.nombres_alumnos).toEqual(['Nombre al1', 'Nombre al3']);
      expect(errores().length).toBe(1);
    }));

    describe('fin de ruta', () => {
      it('al bajar al ultimo alumno libera la ruta y vuelve al inicio', fakeAsync(() => {
        enRuta('al1');
        pulsar('.bajar-btn');
        confirmar();

        expect(batchUpdate.calls.allArgs()).toEqual([
          ['auxiliar/aux1', { aux_estado: 0 }],
          ['conductor/cond1', { con_estado: 0 }],
        ]);
        expect(commit).toHaveBeenCalledTimes(1);
        expect(toasts.length).toBe(1);
        expect(toasts[0].header).toContain('Ha finalizado la ruta');
        // Mientras se ve el toast no se puede cerrar por segunda vez.
        expect(component.puedeFinalizar).toBeFalse();

        cerrarToast();
        flushMicrotasks();
        expect(navigate).toHaveBeenCalledOnceWith(INICIO);
        expect(dataService.ids_alumnos).toEqual([]);
      }));

      it('si falla el cierre no felicita ni sale, y "Finalizar ruta" reintenta', fakeAsync(() => {
        commit.and.rejectWith(new Error('unavailable'));
        enRuta('al1');
        pulsar('.bajar-btn');
        confirmar();

        expect(toasts.length).toBe(1);
        expect(errores()[0].message).toContain('No se pudo cerrar la ruta');
        expect(navigate).not.toHaveBeenCalled();
        expect(component.puedeFinalizar).toBeTrue();
        // InicioConductorGuard usa esta lista para retener al conductor.
        expect(dataService.ids_alumnos.length).toBeGreaterThan(0);

        commit.and.resolveTo();
        component.finalizarRuta();
        flushMicrotasks();
        expect(confirmar()).toBeUndefined();
        expect(commit).toHaveBeenCalledTimes(2);
        expect(navigate).toHaveBeenCalledOnceWith(INICIO);
      }));

      it('no deja finalizar con alumnos a bordo', fakeAsync(() => {
        enRuta('al1');
        component.finalizarRuta();
        flushMicrotasks();

        expect(alerta).toBeUndefined();
        expect(toasts[0].message).toContain('Baje a todos los alumnos');
        expect(commit).not.toHaveBeenCalled();
      }));
    });
  });
});
