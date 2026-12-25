# GRAFIT

Przeglądarkowa strzelanka FPS, w której wszyscy są patyczakami, świat jest narysowany ołówkiem,
a akcję oglądasz z kamery przypiętej do klatki piersiowej.

Gra jest w całości autorska: własne mapy, bronie, postacie, animacje i dźwięki. Obraz i dźwięk powstają w kodzie,
a jedynymi plikami są bryły rekwizytów i kilku części ubrań w folderze `assets`.

## Jak grać

- **W internecie:** otwórz stronę gry z GitHub Pages.
- **Na swoim komputerze (Windows):** pobierz repozytorium i kliknij dwa razy `graj.bat`.

Potrzebna jest przeglądarka z WebGL2 (Chrome, Edge, Firefox). Biblioteki Three.js i PeerJS (licencja MIT)
są w folderze `vendor`.

## Granie z kolegami

1. Jedna osoba wybiera **Zagraj z kolegami → Stwórz pokój** i wysyła reszcie kod albo link.
2. Pozostali wpisują kod i klikają, że są gotowi.
3. Gospodarz ustawia tryb i mapę, po czym startuje.

Gracze łączą się bezpośrednio ze sobą, a gospodarz sędziuje. Jeśli gospodarz wyjdzie, mecz się kończy.
Gdy sieć na to nie pozwala (transfer komórkowy, szkoła, firma), gra po kilku sekundach sama przechodzi na własny
serwer pośredni (`worker/index.js` na Cloudflare), a gdyby nie odpowiadał, na publiczny serwer HiveMQ. Ping jest wtedy wyższy,
a przez serwer przechodzą nicki i ruchy w grze, bez szyfrowania między graczami.

## Tryby

| Tryb | Zasady |
| --- | --- |
| Pojedynek | 1v1, 1v1v1 albo 1v1v1v1, rundy bez odradzania |
| Każdy na każdego | powrót do gry po 3 sekundach, liczą się eliminacje |
| Drużyny | dwa składy, rundy bez odradzania |
| Fale | wspólnie przeciwko botom, dziesięć coraz trudniejszych fal |

Puste miejsca mogą zająć boty. W pokoju mieści się do 8 osób.

## Mapy

| Mapa | Rozmiar |
| --- | --- |
| Szpital | średnia, do 10 graczy razem z botami, ciemna, z mrugającymi świetlówkami |
| Podwórko | mała, do 6 osób |
| Strych | mała, do 6 osób |
| Kamienica | średnia, do 10 graczy razem z botami |
| Blokowisko | średnia, do 10 graczy razem z botami |
| Drukarnia | średnia, do 10 graczy razem z botami |

Rzut z góry na kartach map gra rysuje z prawdziwych ścian i osłon. Ciemna mapa ma kartę narysowaną kredą
na czarnym kartonie: tam potrzebna jest latarka.

## Warsztat

Każda broń ma w arsenale własny zestaw części: celownik, wylot lufy, chwyt, magazynek, laser i latarkę. Gra
zapamiętuje go osobno dla każdej broni. Paski pokazują prawdziwe liczby z meczu, a czerwona kreska to broń bez
dodatków. Każda część coś daje i coś zabiera, więc żadna nie jest obowiązkowa.

## Światło i dźwięk

- Strzelacie farbą. Kulka zostawia plamę w kolorze strzelca na ścianach i na ludziach.
- W ciemności boty widzą tylko to, co oświetlone, bliskie albo głośne. Twoja latarka działa w obie strony:
  pokazuje drogę i pokazuje ciebie. Zdradza cię też błysk strzału, chyba że masz tłumik.
- Skradanie (Shift) jest całkiem bezgłośne, ale wolne. Zwykły chód niesie się na pół piętra. Biegania nie ma.
- Mecz włącza pełny ekran, żeby Ctrl+W (kucanie i krok w przód) nie zamknęło karty w Chromie i Edge'u.
- Seria trzyma się celu tylko wtedy, gdy broń jest pewnie złożona: celujesz, stoisz albo kucasz. W biegu lufa ucieka.

## Sterowanie

| Klawisz | Działanie |
| --- | --- |
| WASD, Shift | chodzenie, bezgłośne skradanie |
| Spacja | skok, a przy przeszkodzie wspinanie |
| Ctrl | kucanie |
| Q / E | wychylenie w lewo / w prawo |
| Myszka: lewy, prawy | strzał, celowanie |
| R, T | przeładowanie, sprawdzenie magazynka |
| B, F, H | tryb ognia, latarka, laser |
| G, V | granat, cios ołówkiem |
| 1, 2, kółko | zmiana broni |
| Tab, Esc | tabela wyników, pauza |

Klawisze zmienisz w ustawieniach. W pierwszym meczu gra sama podpowiada, jak chodzić, wychylać się, celować,
przeładować i sprawdzić magazynek. Enter chowa podpowiedzi, a w menu „Sterowanie” włączysz je od nowa.

Celownika na środku ekranu nie ma: kulka leci tam, gdzie patrzy lufa. Jeśli kręci Ci się w głowie,
wybierz w ustawieniach kamery „Mniej bujania”.

## Dla ciekawskich

Czysty JavaScript (moduły ES), bez kroku budowania. Interfejs sprawdzisz osobno pod adresem `test/ui.html`. Opis modułów: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
