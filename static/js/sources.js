// Where the data comes from: the help page lists these, README.md too
// (test_sources_are_named_everywhere).
export const SOURCES = [
    { name: 'NASA/JPL DE421', url: 'https://ssd.jpl.nasa.gov/planets/eph_export.html', use: 'source_planets', licence: 'public domain' },
    { name: 'Skyfield', url: 'https://rhodesmill.org/skyfield/', use: 'source_skyfield', licence: 'MIT' },
    { name: 'IAU Minor Planet Center', url: 'https://www.minorplanetcenter.net/', use: 'source_mpc', licence: null },
    { name: 'Hipparcos (ESA 1997)', url: 'https://www.cosmos.esa.int/web/hipparcos', use: 'source_stars', licence: null },
    { name: 'IAU Catalog of Star Names', url: 'https://www.pas.rochester.edu/~emamajek/WGSN/IAU-CSN.txt', use: 'source_star_names', licence: 'CC BY' },
    { name: 'd3-celestial (Olaf Frohn)', url: 'https://github.com/ofrohn/d3-celestial', use: 'source_d3', licence: 'BSD 3-Clause' },
    { name: 'Stellarium', url: 'https://github.com/Stellarium/stellarium', use: 'source_figures', licence: 'GPL' },
    { name: 'Stellarium Sky Cultures', url: 'https://github.com/Stellarium/stellarium-skycultures', use: 'source_cultures', licence: 'CC BY-SA' },
    { name: 'OpenNGC (Mattia Verga)', url: 'https://github.com/mattiaverga/OpenNGC', use: 'source_deepsky', licence: 'CC BY-SA 4.0' },
    { name: 'IMO Meteor Shower Calendar', url: 'https://www.imo.net/', use: 'source_showers', licence: null },
    { name: 'SatNOGS DB', url: 'https://db.satnogs.org/', use: 'source_orbits', licence: 'CC BY-SA 4.0' },
    { name: 'CelesTrak', url: 'https://celestrak.org/', use: 'source_orbits_reserve', licence: null },
    { name: 'Open-Meteo', url: 'https://open-meteo.com/', use: 'source_weather', licence: 'CC BY 4.0' },
    { name: 'OpenStreetMap Nominatim', url: 'https://www.openstreetmap.org/copyright', use: 'source_places', licence: 'ODbL' },
    { name: 'Jean Meeus, Astronomical Algorithms', url: 'https://en.wikipedia.org/wiki/Jean_Meeus', use: 'source_moons', licence: null },
];
