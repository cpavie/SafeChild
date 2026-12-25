import { ComponentFixture, TestBed, waitForAsync } from '@angular/core/testing';
import { IonicModule } from '@ionic/angular';
import { Geolocation } from '@awesome-cordova-plugins/geolocation/ngx';
import { RouterTestingModule } from '@angular/router/testing';

import { proveedoresDePrueba } from '../../../testing/dobles-firebase';

import { RastreoConductorPage } from './rastreo-conductor.page';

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
});
