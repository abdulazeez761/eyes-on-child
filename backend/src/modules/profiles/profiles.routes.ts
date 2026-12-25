import { Router, type RequestHandler } from 'express';
import type { IProfileRepository } from '../../database/repositories.js';
import type { ChildProfileRecord } from '../../database/types.js';
import { validateBody } from '../../middleware/validate.js';
import { NotFoundError } from '../../utils/errors.js';
import { createProfileSchema, updateProfileSchema } from './profiles.schema.js';

function serializeProfile(p: ChildProfileRecord) {
  return {
    id: p.id,
    display_name: p.displayName,
    birth_year: p.birthYear,
    created_at: p.createdAt.toISOString(),
    updated_at: p.updatedAt.toISOString(),
  };
}

export function createProfilesRouter(
  profilesRepo: IProfileRepository,
  requireParentAuth: RequestHandler,
) {
  const router = Router();
  router.use(requireParentAuth);

  router.get('/', async (req, res, next) => {
    try {
      const list = await profilesRepo.listProfilesByUser(req.parent!.userId);
      res.json({ profiles: list.map(serializeProfile) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', validateBody(createProfileSchema), async (req, res, next) => {
    try {
      const created = await profilesRepo.createProfile({
        userId: req.parent!.userId,
        displayName: req.body.display_name,
        birthYear: req.body.birth_year ?? null,
      });
      res.status(201).json({ profile: serializeProfile(created) });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:profileId', validateBody(updateProfileSchema), async (req, res, next) => {
    try {
      const updated = await profilesRepo.updateProfile(
        String(req.params.profileId),
        req.parent!.userId,
        {
          displayName: req.body.display_name,
          birthYear: req.body.birth_year,
        },
      );
      if (!updated) throw new NotFoundError('Child profile not found.');
      res.json({ profile: serializeProfile(updated) });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:profileId', async (req, res, next) => {
    try {
      const deleted = await profilesRepo.deleteProfile(
        String(req.params.profileId),
        req.parent!.userId,
      );
      if (!deleted) throw new NotFoundError('Child profile not found.');
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  });

  return router;
}
