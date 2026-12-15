# Lokal parallellkörning för Yetric

Skriptet jämför Yetrics fantasyflöde med appens publicerade NHL-resultatarkiv. Båda läses in separat. För varje match sparas första observerade tid med komplett poängunderlag, senaste läsning och ändrade statistikvärden. Matcher kopplas via matchdag i New York och de två lagkoderna, spelare via NHL-ID.

Kör en enstaka läsning från repots rot:

```bash
python3 -B scripts/yetric_parallel_check.py --date 2026-12-14 --state /tmp/fsa-yetric-parallel-20262027.json
```

Byt datum för nästa omgång. Upprepa `--date` för att bevaka tidigare matchdagar samtidigt och återanvänd samma tillståndsfil för säsongen. Lägg till `--interval SEKUNDER` för löpande läsning med den frekvens som godkänts för driftprovet. Standardläget kör en gång. Använd ett verktyg åt gången med samma API-uppgifter och en skrivande process per tillståndsfil.

En avvikelse anges som NHL-värde följt av Yetric-värde. Positiv tidsskillnad innebär att Yetric observerades komplett senare. Tiderna beror på när skriptet körs, avläsningsintervallet och att de två källorna läses i följd. Redan färdiga omgångar kan användas för poängjämförelse. För att mäta fördröjning behöver insamlingen starta före utfallet är publicerat.

Komplett innebär att källan har alla poängfält för sina rapporterade utespelare och båda lagkorten. Skillnader i rapporterade spelarrader visas när båda källorna finns. Lagkortets insläppta mål summeras från målvaktsrader. Saknade poängvärden sparas aldrig som noll. Vid nätfel eller ofullständig match sparas föregående kompletta värden så att senare rättelser kan jämföras.

Provkörningen den 14 december (NHL:s matchdag) gav fem kompletta matcher från vardera källan. Fyra stämde direkt och Buffalo–Ottawa gav sju statistikskillnader mot det publicerade arkivet. Separat kontroll i säsongspiloten fann att dessa värden stämde med NHL:s färska officiella boxscore. Provkörningen mätte ingen fördröjning vid slutsignal. Sju matchdagars löpande driftprov återstår.

## Schemalagt driftprov i GitHub Actions

`Parallell kontroll av Yetric` är förberett i `.github/workflows/yetric-parallel-check.yml`. Schemat kör var tredje timme i UTC och kontrollerar i standardläget dagens och de två föregående matchdagarnas data enligt New York-tid. Schemat kan justeras genom att ändra cron-raden. En manuell körning kan ange en enskild matchdag.

Flödet behöver GitHub Actions-hemligheterna `SPORTS_API_CLIENT_ID` och `SPORTS_API_CLIENT_SECRET`. Det återläser föregående tillstånd från Actions cache och sparar en JSON-rapport per körning som en artefakt i 30 dagar. Cache kan återställas till tomt tillstånd om GitHub har rensat den. Driftprovet bör följas i Actions för att fånga uteblivna eller misslyckade körningar. Det använder läsrättigheter till repot och skriver ingen appdata. Det schemalagda flödet börjar köras först när det finns på repots standardbranch.
