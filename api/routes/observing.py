"""The observing endpoints: the night, the year's events, satellite passes."""
import asyncio
import logging

from fastapi import APIRouter, HTTPException, Query

from api.helpers import parse_time_param
from api.observing import compute_events, compute_night, compute_passes

router = APIRouter()
logger = logging.getLogger(__name__)

Lat = Query(..., ge=-90, le=90)
Lon = Query(..., ge=-180, le=180)
Elevation = Query(0, ge=-500, le=9000)


async def _run(what: str, compute, *args):
    try:
        return await asyncio.to_thread(compute, *args)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("%s failed", what)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.get("/night")
async def get_night(lat: float = Lat, lon: float = Lon, elevation: float = Elevation, time: str | None = None):
    """Darkness, Moon and the tracks of the bodies in the night of ``time``."""
    return await _run("Night", compute_night, lat, lon, elevation, parse_time_param(time))


@router.get("/events")
async def get_events(lat: float = Lat, lon: float = Lon, elevation: float = Elevation, time: str | None = None):
    """Phases, eclipses, conjunctions, oppositions and elongations of the next year."""
    return await _run("Events", compute_events, lat, lon, elevation, parse_time_param(time))


@router.get("/satellites")
async def get_satellites(lat: float = Lat, lon: float = Lon, elevation: float = Elevation):
    """Visible passes of bright satellites in the next days, from now."""
    return await _run("Satellite passes", compute_passes, lat, lon, elevation)
