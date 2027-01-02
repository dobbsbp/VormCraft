import { CITIES, cityOf, dayFromNumber, dayOfYear, sunPosition, sunTimes, type Place, type Sun } from '../doc/Sun';
import { locale, tr, trAttr } from '../i18n';

const clockText = (minutes: number) => new Date(2027, 0, 1, 0, minutes).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
const dayText = (month: number, day: number, style: 'long' | 'short' = 'long') => new Date(2027, month - 1, day).toLocaleDateString(locale(), { day: 'numeric', month: style });

/** The turning points of the year: the days shadows are usually compared on. */
const DAYS: readonly [month: number, day: number][] = [[3, 20], [6, 21], [9, 23], [12, 21]];

/** "Indonesia: Jakarta", with the country in the app's language, in that language's order. */
function cityLabels(): { label: string; place: Place }[] {
  const countries = new Intl.DisplayNames(locale(), { type: 'region' });
  return CITIES.map((c) => ({ label: `${countries.of(c.country) ?? c.country}: ${c.name}`, place: c })).sort((a, b) => a.label.localeCompare(b.label, locale()));
}

/**
 * Sun and shadows: time, day, place and north. The view changes as you choose (`preview`); Cancel
 * puts it back. Resolves to the choice, or null if cancelled.
 */
export function showSunDialog(start: Sun, preview: (sun: Sun) => void): Promise<Sun | null> {
  const cities = cityLabels();
  const dlg = document.createElement('dialog');
  dlg.className = 'modal backdrop-dialog sun-dialog';
  dlg.innerHTML = `
    <form method="dialog">
      <h2>${tr('Sun and shadows')}</h2>
      <label class="row"><input type="checkbox" name="on"> ${tr('Show shadows')}</label>
      <fieldset>
        <label class="slide"><span>${tr('Time')}</span> <input type="range" name="minutes" min="0" max="1435" step="5"> <output name="time"></output></label>
        <label class="slide"><span>${tr('Date')}</span> <input type="range" name="date" min="0" max="364" step="1"> <output name="day"></output></label>
        <div class="presets"></div>
        <p class="note" name="times" aria-live="polite"></p>
        <label class="row">${tr('Place##location')} <select name="city"><option value="">${tr('Another place')}</option>${cities.map((c, i) => `<option value="${i}"></option>`).join('')}</select></label>
        <div class="row">
          <label>${tr('Latitude')} <input type="number" name="latitude" min="-90" max="90" step="any" required></label>
          <label>${tr('Longitude')} <input type="number" name="longitude" min="-180" max="180" step="any" required></label>
        </div>
        <label class="row" title="${trAttr('How far north is turned clockwise from the green axis, in degrees')}">${tr('North')} <input type="number" name="north" min="-360" max="360" step="any" required> °</label>
      </fieldset>
      <p class="note">${tr('Saved with the design. Scenes remember it too.')}</p>
      <div class="buttons">
        <button type="button" value="cancel">${tr('Cancel')}</button>
        <button type="submit" value="ok" class="primary">${tr('OK')}</button>
      </div>
    </form>`;
  const form = dlg.querySelector('form')!;
  const field = <T extends HTMLElement = HTMLInputElement>(name: string) => form.querySelector<T>(`[name="${name}"]`)!;
  const number = (name: string) => field(name).valueAsNumber;
  const city = field<HTMLSelectElement>('city');
  cities.forEach((c, i) => (city.options[i + 1].textContent = c.label));
  let zone = start.place.zone;

  const read = (): Sun => ({ on: field('on').checked, ...dayFromNumber(number('date')), minutes: number('minutes'), place: { latitude: number('latitude'), longitude: number('longitude'), zone }, north: number('north') });
  const changed = () => {
    form.querySelector('fieldset')!.disabled = !field('on').checked;
    // A number half typed: wait for the rest.
    if (!form.checkValidity()) return;
    const s = read();
    const known = cityOf(s.place);
    city.value = known ? String(cities.findIndex((c) => c.place === known)) : '';
    field<HTMLOutputElement>('time').value = clockText(s.minutes);
    field<HTMLOutputElement>('day').value = dayText(s.month, s.day);
    const t = sunTimes(s);
    const times = t === 'up' ? tr('The sun does not set on this day.') : t === 'down' ? tr('The sun does not rise on this day.') : tr('Sunrise {rise}, sunset {set}.', { rise: clockText(t.rise), set: clockText(t.set) });
    const down = t !== 'down' && sunPosition(s).altitude < 1 ? ` ${tr('The sun is down at this time, so there are no shadows.')}` : '';
    field<HTMLElement>('times').textContent = times + down;
    preview(s);
  };
  for (const [month, day] of DAYS) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: dayText(month, day, 'short') });
    b.addEventListener('click', () => {
      field('date').value = String(dayOfYear(month, day));
      changed();
    });
    form.querySelector('.presets')!.append(b);
  }
  // A city brings its clock too; a place typed in keeps the clock of the city before it.
  city.addEventListener('change', () => {
    const c = cities[Number(city.value)]?.place;
    if (!city.value || !c) return;
    zone = c.zone;
    field('latitude').value = String(c.latitude);
    field('longitude').value = String(c.longitude);
  });
  form.addEventListener('input', (e) => {
    if (e.target !== city) changed();
  });
  form.addEventListener('change', changed);

  field('on').checked = start.on;
  field('minutes').value = String(start.minutes);
  field('date').value = String(dayOfYear(start.month, start.day));
  field('latitude').value = String(start.place.latitude);
  field('longitude').value = String(start.place.longitude);
  field('north').value = String(start.north);
  changed();
  document.body.append(dlg);

  return new Promise((resolve) => {
    const finish = (v: Sun | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    form.querySelector('button[value="cancel"]')!.addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', () => finish(null));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      finish(read());
    });
    dlg.showModal();
  });
}
