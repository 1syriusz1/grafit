# GRAFIT

Przeglądarkowa strzelanka FPS, w której wszyscy są patyczakami, świat jest narysowany ołówkiem,
a akcję oglądasz z kamery przypiętej do klatki piersiowej.

Gra jest w całości autorska: własne mapy, bronie, postacie, animacje i dźwięki. Nie ma w niej żadnych
plików graficznych ani audio. Wszystko powstaje w kodzie.

## Jak grać

- **W internecie:** otwórz stronę gry z GitHub Pages.
- **Na swoim komputerze (Windows):** pobierz repozytorium i kliknij dwa razy `graj.bat`.

Potrzebna jest przeglądarka z WebGL2 (Chrome, Edge, Firefox) i połączenie z internetem, bo biblioteki
Three.js i PeerJS wczytują się z jsDelivr.

## Granie z kolegami

1. Jedna osoba wybiera **Zagraj z kolegami → Stwórz pokój** i wysyła reszcie kod albo link.
2. Pozostali wpisują kod i klikają, że są gotowi.
3. Gospodarz ustawia tryb i mapę, po czym startuje.

Gracze łączą się bezpośrednio ze sobą, a gospodarz sędziuje. Jeśli gospodarz wyjdzie, mecz się kończy.
Niektóre sieci (szkolne, firmowe) blokują takie połączenia. Wtedy pokój powinien założyć ktoś inny.

## Tryby

| Tryb | Zasady |
| --- | --- |
| Pojedynek | 1v1, 1v1v1 albo 1v1v1v1, rundy bez odradzania |
| Każdy na każdego | odradzanie po 3 sekundach, liczą się trafienia |
| Drużyny | rundy bez odradzania |
| Fale | wspólnie przeciwko botom |

Puste miejsca mogą zająć boty.

## Sterowanie

| Klawisz | Działanie |
| --- | --- |
| WASD, Shift, Alt | ruch, sprint, cichy chód |
| Spacja | skok, a przy przeszkodzie wspinanie |
| C | kucanie |
| Q / E | wychylenie w lewo / w prawo |
| Myszka: lewy, prawy | strzał, celowanie |
| R, T | przeładowanie, sprawdzenie magazynka |
| B, F, H | tryb ognia, latarka, laser |
| G, V | granat, cios ołówkiem |
| 1, 2, kółko | zmiana broni |
| Tab, Esc | tabela wyników, pauza |

Celownika na środku ekranu nie ma: kula leci tam, gdzie patrzy lufa. Jeśli kręci Ci się w głowie,
zmniejsz w ustawieniach bujanie kamery i zniekształcenie obiektywu.

## Dla ciekawskich

Czysty JavaScript (moduły ES), bez kroku budowania. Opis modułów: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
