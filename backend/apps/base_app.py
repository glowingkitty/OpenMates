# backend/apps/base_app.py
#
# This module defines the BaseApp class, which serves as a foundational
# class for all specialized applications (e.g., AIApp, WebApp).
# It handles common functionalities like loading and validating app.yml metadata.

import yaml
import os
import logging
from typing import Dict, Any, List, Optional, Union, get_origin, get_args
from pydantic import BaseModel
from fastapi import FastAPI, HTTPException, Request
import httpx
import importlib
from backend.apps.lazy_skill_classes import LazySkillClasses, resolve_skill_class
import json
from celery import Celery
from kombu import Queue
from urllib.parse import quote

from backend.shared.python_schemas.app_metadata_schemas import (
    AppYAML,
    AppSkillDefinition,
    AppFocusDefinition,
    skill_has_provider_support,
)
from backend.core.api.app.services.translations import TranslationService
from backend.core.api.app.utils.config_manager import config_manager
from backend.apps.ai.processing.rate_limiting import RateLimitScheduledException
from backend.shared.python_utils.chat_recovery_context import RequiredRecoveryOutputError, SkillRequestRejected
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError

logger = logging.getLogger(__name__)

INTERNAL_API_BASE_URL = os.getenv("INTERNAL_API_BASE_URL", "http://api:8000")
INTERNAL_API_TIMEOUT = 10
INTERNAL_API_SHARED_TOKEN = os.getenv("INTERNAL_API_SHARED_TOKEN")
INTERNAL_REQUEST_CONTEXT_FIELDS = {
    '_user_id',
    '_api_key_name',
    '_api_key_hash',
    '_device_hash',
    '_external_request',
}


def _is_list_annotation(annotation: Any) -> bool:
    origin = get_origin(annotation)
    if origin is list or annotation is list:
        return True
    annotation_text = str(annotation)
    return "List" in annotation_text or annotation_text.startswith("list[")


def _pydantic_model_accepts_internal_context(model_type: Any) -> bool:
    """Return true when a request model declares underscore context aliases."""

    fields = getattr(model_type, "model_fields", None) or getattr(model_type, "__fields__", {})
    for field_name, field_info in fields.items():
        aliases = {field_name, getattr(field_info, "alias", None)}
        validation_alias = getattr(field_info, "validation_alias", None)
        if isinstance(validation_alias, str):
            aliases.add(validation_alias)
        if any(alias in INTERNAL_REQUEST_CONTEXT_FIELDS for alias in aliases if alias):
            return True
    return False


def _clean_request_body_for_pydantic_model(
    request_body: Dict[str, Any],
    model_types: list[Any],
) -> Dict[str, Any]:
    """Strip internal metadata unless the request model explicitly accepts it."""

    preserve_context = any(_pydantic_model_accepts_internal_context(model_type) for model_type in model_types)
    return {
        k: v for k, v in request_body.items()
        if not k.startswith("_") or (preserve_context and k in INTERNAL_REQUEST_CONTEXT_FIELDS)
    }


class CreditChargePayload(BaseModel):
    user_id: str
    user_id_hash: str
    credits: int
    skill_id: str
    app_id: str
    idempotency_key: Optional[str] = None
    usage_details: Optional[Dict[str, Any]] = None

class BaseApp:
    """
    Holds app metadata, resolved skill classes, and the in-process dispatch entry point.

    Two construction modes:
      1. ``register_http_routes=True`` (default, legacy) — also creates a FastAPI
         instance and registers ``/health``, ``/metadata``, and ``/skills/{id}`` routes.
         Used by the deprecated standalone per-app Uvicorn containers.
      2. ``register_http_routes=False`` (in-process) — skips FastAPI creation entirely.
         Used by ``api`` and Celery workers, which call ``dispatch_skill()`` directly
         via the in-process ``SkillRegistry`` instead of going over HTTP.

    See: docs/architecture/apps/app-skills.md (in-process loading) and OPE-342.
    """

    def __init__(
        self,
        app_dir: str,
        app_yml_filename: str = "app.yml",
        app_port: int = 8001,
        register_http_routes: bool = True,
        preloaded_config_dict: Optional[Dict[str, Any]] = None,
    ):
        self.app_dir = app_dir
        self.app_yml_path = os.path.join(self.app_dir, app_yml_filename)
        self.app_config: Optional[AppYAML] = None
        self.app_id: str = os.path.basename(self.app_dir.rstrip(os.sep))
        self.is_valid = False
        self.port = app_port
        self._preloaded_config_dict = preloaded_config_dict
        # Worker processes import skill classes on first use (lazy_skill_classes.py).
        self._lazy_skill_classes = not register_http_routes
        self.skill_classes: Dict[str, type] = {}  # skill_id -> resolved class (populated by _resolve_skill_classes)
        self.celery_producer = self._initialize_celery_producer()

        # Initialize translation service to load translations from YAML files
        # This ensures translations are ready for skill initialization and metadata endpoint
        try:
            self.translation_service = TranslationService()
            logger.info(f"Translation service initialized for app '{self.app_id}'")
        except Exception as e:
            logger.warning(f"Failed to initialize translation service for app '{self.app_id}': {e}. Translations may not be available.")
            self.translation_service = None

        self._load_and_validate_app_yml()

        if self.app_config:
            if self.app_config.id:
                self.app_id = self.app_config.id
            else:
                self.app_config.id = self.app_id

        logger.info(f"BaseApp initialized. Effective App ID: {self.app_id} (http_routes={register_http_routes})")

        # Resolve skill class_path -> class via importlib. Used by both modes:
        # in-process dispatch reads self.skill_classes directly, and the legacy
        # HTTP route registration loops over the same dict.
        self._resolve_skill_classes(lazy=self._lazy_skill_classes)

        if register_http_routes:
            self.fastapi_app = FastAPI(
                title=self.name_translation_key or self.app_id or "BaseApp",
                description=self.description or "A base application.",
                version="0.1.0"
            )
            self._register_default_routes()
            self._register_skill_routes()
        else:
            self.fastapi_app = None

    def _resolve_skill_classes(self, lazy: bool = False) -> None:
        """
        Resolve every skill's ``class_path`` string into an actual class via importlib,
        populating ``self.skill_classes``. Called once at construction.

        ``lazy=True`` (worker processes, no HTTP routes) imports each skill class on
        first use instead of all at once; see ``lazy_skill_classes``. A failed import
        logs ERROR and makes only that skill unavailable (REST returns 404, the AI
        preprocessor doesn't see it as a tool); the app and its other skills keep working.
        """
        self.skill_classes = {}
        if not self.is_valid or not self.app_config or not self.app_config.skills:
            return

        class_paths = {
            skill_def.id: skill_def.class_path
            for skill_def in self.app_config.skills
            if skill_def.class_path
        }
        for skill_def in self.app_config.skills:
            if not skill_def.class_path:
                logger.debug(f"Skill '{self.app_id}.{skill_def.id}' has no class_path, skipping (not implemented)")
        if lazy:
            self.skill_classes = LazySkillClasses(self.app_id, class_paths)
            return
        for skill_id, class_path in class_paths.items():
            skill_class = resolve_skill_class(self.app_id, skill_id, class_path)
            if skill_class is not None:
                self.skill_classes[skill_id] = skill_class

    def _get_skill_models(self, skill_def: AppSkillDefinition):
        """
        Determine the request and response models for a skill at registration time.
        Looks for standard model names in the skill's module.
        """
        SkillRequestModel = None
        SkillResponseModel = None
        
        if skill_def.class_path:
            try:
                # Import the skill module to get its models
                module_path, class_name = skill_def.class_path.rsplit('.', 1)
                # module_path might be 'backend.apps.ai.skills.ask_skill' or 'ai.skills.ask_skill'
                # BaseApp handles it relative to backend.apps
                if not module_path.startswith('backend.'):
                    full_module_path = f"backend.apps.{module_path}"
                else:
                    full_module_path = module_path
                    
                skill_module = importlib.import_module(full_module_path)
                
                # Standard model names to look for
                request_names = ['AskSkillRequest', 'OpenAICompletionRequest', 'SearchRequest', 'ReadRequest', 'TranscriptRequest', 'GetDocsRequest', 'ImageGenerationRequest', 'Request']
                response_names = ['AskSkillResponse', 'OpenAICompletionResponse', 'SearchResponse', 'ReadResponse', 'TranscriptResponse', 'GetDocsResponse', 'ImageGenerationResponse', 'Response']
                
                found_requests = []
                for name in request_names:
                    if hasattr(skill_module, name):
                        model = getattr(skill_module, name)
                        if model not in found_requests:
                            found_requests.append(model)
                
                if found_requests:
                    if len(found_requests) > 1:
                        SkillRequestModel = Union[tuple(found_requests)]
                    else:
                        SkillRequestModel = found_requests[0]

                found_responses = []
                for name in response_names:
                    if hasattr(skill_module, name):
                        model = getattr(skill_module, name)
                        if model not in found_responses:
                            found_responses.append(model)
                
                if found_responses:
                    if len(found_responses) > 1:
                        SkillResponseModel = Union[tuple(found_responses)]
                    else:
                        SkillResponseModel = found_responses[0]
            except Exception as e:
                logger.warning(f"Could not load models for skill '{skill_def.id}' from '{skill_def.class_path}': {e}")
                
        return SkillRequestModel, SkillResponseModel

    def _register_skill_routes(self):
        if not self.is_valid or not self.app_config or not self.app_config.skills:
            return

        for skill_def in self.app_config.skills:
            try:
                # Skip skills without a class_path (unimplemented placeholders)
                if not skill_def.class_path:
                    logger.debug(f"Skill '{skill_def.id}' has no class_path, skipping route registration (not implemented)")
                    continue
                
                module_path, class_name = skill_def.class_path.rsplit('.', 1)
                module = importlib.import_module(module_path)
                skill_class_attr = getattr(module, class_name)

                if not isinstance(skill_class_attr, type):
                    logger.error(f"Skill '{skill_def.id}' class_path '{skill_def.class_path}' does not point to a class. Skipping.")
                    continue

                # Determine models for documentation
                SkillRequestModel, SkillResponseModel = self._get_skill_models(skill_def)
                
                # If no request model found but tool_schema exists, create one from schema
                if not SkillRequestModel and skill_def.tool_schema:
                    try:
                        # For simple documentation, we'll just use the tool_schema's example or a generic one
                        # Generating a full model from JSON schema is complex, so let's use a simpler approach
                        # using Body(..., example=...) in the handler
                        pass
                    except Exception:
                        pass
                
                # CRITICAL: Capture all values as default parameters to avoid Python closure late-binding issues
                skill_id_for_route = skill_def.id
                captured_skill_def = skill_def
                captured_skill_class = skill_class_attr

                # Prepare the description for the endpoint
                route_description = f"Execute the {skill_def.id} skill."
                if skill_def.description_translation_key:
                    route_description = self._resolve_translation_key(skill_def.description_translation_key)
                
                route_description += " The skill will be executed, billed, and a usage entry will be created automatically. Requires API key authentication."

                from fastapi import Body

                # Use a dummy parameter with Body() to provide documentation
                # FastAPI will ignore it if it's not used, but it will show up in Swagger
                @self.fastapi_app.post(
                    f"/skills/{skill_id_for_route}", 
                    tags=["Skills"], 
                    name=f"execute_skill_{skill_id_for_route}",
                    response_model=SkillResponseModel,
                    description=route_description
                )
                async def _dynamic_skill_executor(
                    request: Request,
                    body: Any = Body(
                        None, 
                        alias="request_body",
                        description=f"Request body for {skill_id_for_route} skill.",
                        example=skill_def.tool_schema.get('example', {}) if skill_def.tool_schema else None
                    ),
                    skill_definition=captured_skill_def,
                    captured_class=captured_skill_class
                ):
                    """
                    Dynamic skill executor endpoint.
                    Supports both internal format and OpenAI-compatible format.
                    Automatically detects the request format based on the skill's execute method signature.
                    """
                    # We still use the manual parsing in _execute_skill_route
                    return await self._execute_skill_route(request, skill_definition, captured_class)

            except Exception as e:
                logger.error(f"Unexpected error registering skill route for '{skill_def.id}': {e}", exc_info=True)

    async def _execute_skill_route(self, request: Request, skill_definition, captured_class):
        """
        Legacy FastAPI route handler. Parses the Request body as JSON, then
        delegates to the shared in-process dispatcher. Only used by the old
        per-app Uvicorn containers (now deprecated by OPE-342).
        """
        try:
            body_bytes = await request.body()
            if not body_bytes:
                raise HTTPException(status_code=400, detail="Request body is required")
            request_body = json.loads(body_bytes.decode('utf-8'))
            if not isinstance(request_body, dict):
                raise HTTPException(status_code=400, detail="Request body must be a JSON object")
        except json.JSONDecodeError as e:
            logger.error(f"[SKILL_ROUTE] Invalid JSON in request body: {e}")
            raise HTTPException(status_code=400, detail=f"Invalid JSON in request body: {str(e)}")
        except UnicodeDecodeError as e:
            logger.error(f"[SKILL_ROUTE] Invalid encoding in request body: {e}")
            raise HTTPException(status_code=400, detail="Invalid encoding in request body")

        return await self._dispatch_skill_with_class(skill_definition, captured_class, request_body)

    async def dispatch_skill(self, skill_id: str, request_body: Dict[str, Any]) -> Dict[str, Any]:
        """
        In-process skill dispatch entry point. Looks up the skill definition + class
        from this BaseApp's registry, then delegates to ``_dispatch_skill_with_class``.
        Used by:
          - ``backend/core/api/app/services/skill_registry.SkillRegistry.dispatch_skill``
            (which is called by both the REST handler in ``apps_api.py`` and the
            worker dispatcher in ``backend/apps/ai/processing/skill_executor.py``)

        Raises ``HTTPException`` (re-used as a generic error type, even outside FastAPI)
        for missing skill, validation failures, and execution errors.
        """
        skill_definition = self.get_skill_by_id(skill_id)
        if skill_definition is None:
            raise HTTPException(status_code=404, detail=f"Skill '{skill_id}' not found in app '{self.app_id}'")
        captured_class = self.skill_classes.get(skill_id)
        if captured_class is None:
            raise HTTPException(
                status_code=404,
                detail=(
                    f"Skill '{skill_id}' has no resolved implementation in app '{self.app_id}' "
                    f"(class_path import failed at startup; check api logs for the original ImportError)."
                ),
            )
        return await self._dispatch_skill_with_class(skill_definition, captured_class, request_body)

    async def _run_on_openmates_cloud(self, skill_definition, request_body: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Run a remote-safe skill on the OpenMates cloud when this self-hosted
        instance has an OpenMates key and no working local provider; else None.

        Only the user's `requests` list leaves the instance (remote_skills.py).
        """
        from backend.shared.providers.openmates_cloud.client import OpenMatesCloudError
        from backend.shared.providers.openmates_cloud.remote_skills import (
            remote_skill_settings,
            run_remote_skill,
        )

        secrets_manager = request_body.get("_secrets_manager")
        settings = await remote_skill_settings(self.app_id, skill_definition.id, secrets_manager)
        if settings is None:
            return None
        from backend.core.api.app.routes.apps import has_local_provider

        if await has_local_provider(skill_definition, self.app_id, secrets_manager,
                                    request_body.get("_cache_service")):
            return None
        try:
            return await run_remote_skill(settings, self.app_id, skill_definition.id, request_body)
        except OpenMatesCloudError as exc:
            logger.warning("[SKILL_DISPATCH] %s.%s on the OpenMates cloud failed: %s",
                           self.app_id, skill_definition.id, exc.kind)
            raise HTTPException(status_code=exc.status if exc.status in (401, 402, 403, 429) else 503,
                                detail=exc.user_message) from exc

    async def _dispatch_skill_with_class(
        self,
        skill_definition,
        captured_class,
        request_body: Dict[str, Any],
    ) -> Dict[str, Any]:
        """
        Core dispatch: instantiate the skill class, invoke ``execute()`` with the
        right argument shape (Pydantic model / Union / kwargs / list-of-requests),
        and return a JSON-serializable dict.

        Takes a pre-parsed ``request_body`` dict so callers don't need a FastAPI
        Request object. The body of this method was lifted unchanged from the old
        ``_execute_skill_route`` after the JSON parsing block.
        """
        if not skill_has_provider_support(skill_definition):
            raise HTTPException(status_code=503, detail="No supported provider is configured for this capability.")
        remote_result = await self._run_on_openmates_cloud(skill_definition, request_body)
        if remote_result is not None:
            return remote_result
        logger.info(f"[SKILL_DISPATCH] Dispatching skill '{self.app_id}.{skill_definition.id}' (keys={list(request_body.keys())})")

        try:
            logger.debug(f"Executing skill '{skill_definition.id}' with request body: {list(request_body.keys())}")

            # Extract metadata fields (_chat_id, _message_id, _user_id) from request body if present
            # These are used for linking usage entries to chat sessions and identifying the user
            # We'll remove them from request_body before passing to skill to avoid validation errors
            chat_id = request_body.get("_chat_id")
            message_id = request_body.get("_message_id")
            user_id = request_body.get("_user_id")
            api_key_name = request_body.get("_api_key_name")
            api_key_hash = request_body.get("_api_key_hash")
            device_hash = request_body.get("_device_hash")
            external_request = request_body.get("_external_request", False)
            team_id = request_body.get("_team_id")
            # Placeholder embed IDs from main_processor - allows async skills (e.g., images.generate)
            # to update existing placeholder embeds instead of creating new ones
            placeholder_embed_ids = request_body.get("_placeholder_embed_ids")
            same_turn_batch_id = request_body.get("_same_turn_batch_id")
            # User's Vault Transit key ID — injected by main_processor for skills that need
            # server-side Vault access (e.g. images-view looks up embed crypto details)
            user_vault_key_id = request_body.get("_user_vault_key_id")
            # Embed file_path → embed_id UUID index — injected by main_processor for skills that
            # resolve human-readable filenames (embed_ref) to internal embed UUIDs.
            # e.g. images-view uses this to look up the embed in Redis by file_path (original filename)
            file_path_index = request_body.get("_file_path_index")
            # The user's AI model and server settings for the skill's own LLM steps
            # (backend/shared/python_utils/internal_llm_policy.py), injected by main_processor.
            internal_llm_policy = request_body.get("_internal_llm_policy")
            if not isinstance(internal_llm_policy, dict):
                internal_llm_policy = None
            connected_account_access_tokens = request_body.get("_connected_account_access_tokens")
            secrets_manager = request_body.get("_secrets_manager")
            cache_service = request_body.get("_cache_service")
            encryption_service = request_body.get("_encryption_service")
            # In-process callers (the PDF prefetch) may ask pdf.search to rate more keyword hits.
            # Requests from outside never choose it; the skill also clamps the number.
            rerank_candidates = request_body.get("_rerank_candidates")
            if external_request or not isinstance(rerank_candidates, int) or isinstance(rerank_candidates, bool):
                rerank_candidates = None

            # Initialize skill instance. Server-side AI processing may inject a
            # validated model override for user-configurable app skill defaults.
            full_model_ref = skill_definition.full_model_reference
            full_model_ref_override = request_body.get("_full_model_reference_override")
            if isinstance(full_model_ref_override, str) and "/" in full_model_ref_override:
                provider_id, model_id = full_model_ref_override.split("/", 1)
                model_config = config_manager.get_model_pricing(provider_id, model_id)
                expected_skill = f"{self.id}.{skill_definition.id}"
                if model_config and model_config.get("for_app_skill") == expected_skill:
                    full_model_ref = full_model_ref_override
                    logger.info(
                        f"Using model override for skill '{expected_skill}': {full_model_ref_override}"
                    )
                else:
                    logger.warning(
                        f"Ignoring invalid model override '{full_model_ref_override}' for skill "
                        f"'{expected_skill}'."
                    )

            # Resolve translation keys to actual translated strings for BaseSkill initialization
            # BaseSkill expects skill_name and skill_description as strings, not translation keys
            skill_name = self._resolve_translation_key(skill_definition.name_translation_key)
            skill_description = self._resolve_translation_key(skill_definition.description_translation_key)

            skill_instance = captured_class(
                app=self,
                app_id=self.id,
                skill_id=skill_definition.id,
                skill_name=skill_name,
                skill_description=skill_description,
                full_model_reference=full_model_ref,
                pricing_config=skill_definition.pricing.model_dump(exclude_none=True) if skill_definition.pricing else None,
                celery_producer=self.celery_producer,
                skill_operational_defaults=skill_definition.default_config
            )
            
            # (around line 186)
            # Set execution context (chat_id, message_id, user_id) on skill instance
            # This allows skills to use these values when recording usage via record_skill_usage
            if chat_id:
                skill_instance._current_chat_id = chat_id
            if message_id:
                skill_instance._current_message_id = message_id
            
            # We'll collect all context fields to pass as kwargs to execute()
            skill_kwargs = {
                "user_id": user_id,
                "api_key_name": api_key_name,
                "api_key_hash": api_key_hash,
                "device_hash": device_hash,
                "external_request": external_request,
                "team_id": team_id,
                "chat_id": chat_id,
                "message_id": message_id,
                "placeholder_embed_ids": placeholder_embed_ids,
                "same_turn_batch_id": same_turn_batch_id,
                "user_vault_key_id": user_vault_key_id,
                # file_path_index maps embed_ref filenames → embed UUID for skills like images-view
                # that resolve the human-readable filename passed by the LLM to the internal embed ID
                "file_path_index": file_path_index,
                "connected_account_access_tokens": connected_account_access_tokens,
                "secrets_manager": secrets_manager,
                "cache_service": cache_service,
                "encryption_service": encryption_service,
                "rerank_candidates": rerank_candidates,
                "internal_llm_policy": internal_llm_policy,
            }
            if self.id == "design" and skill_definition.id == "author":
                skill_kwargs["design_source"] = request_body.get("_design_source")
                skill_kwargs["design_author_allowed"] = request_body.get("_design_author_allowed") is True
            # Remove None values
            skill_kwargs = {k: v for k, v in skill_kwargs.items() if v is not None}
        except HTTPException:
            raise
        except Exception as init_e:
            logger.error(f"Error initializing skill '{skill_definition.id}': {init_e}", exc_info=True)
            raise HTTPException(status_code=500, detail=f"Error initializing skill '{skill_definition.id}': {str(init_e)}")

        try:
            # Execute the skill - check if execute method expects a Pydantic model or keyword arguments
            if hasattr(skill_instance, 'execute') and callable(skill_instance.execute):
                import inspect
                from pydantic import BaseModel as PydanticBaseModel

                sig = inspect.signature(skill_instance.execute)
                params = sig.parameters

                # Look for a Pydantic BaseModel parameter (excluding self and params with defaults)
                # Also handle Union types that may contain Pydantic models
                # 
                # IMPORTANT: Skip parameters with default values (e.g., secrets_manager: Optional[SecretsManager] = None)
                # These are optional dependency-injected parameters, not request body fields.
                # Without this check, Optional[SecretsManager] would be detected as Union[SecretsManager, None]
                # and the code would incorrectly try to validate the request body against SecretsManager.
                request_model = None
                union_types = None
                first_param = None
                for param_name, param in params.items():
                    if param_name == 'self':
                        continue
                    
                    # Capture the first non-self parameter that doesn't have a default value
                    # (These are typically the main request model or list of requests)
                    if first_param is None and param.default is inspect.Parameter.empty:
                        first_param = param

                    # Skip parameters with default values - these are not request body fields
                    # They are typically dependency-injected (e.g., secrets_manager, cache_service)
                    if param.default is not inspect.Parameter.empty:
                        logger.debug(f"Skipping parameter '{param_name}' with default value for skill '{skill_definition.id}'")
                        continue

                    param_type = param.annotation

                    # Handle string annotations (forward references) by resolving them
                    if isinstance(param_type, str):
                        # Try to resolve the annotation from the module
                        try:
                            module = inspect.getmodule(skill_instance)
                            if module:
                                param_type = getattr(module, param_type, None)
                        except Exception:
                            pass

                    # Check if it's a Union type (e.g., Union[AskSkillRequest, OpenAICompletionRequest])
                    if param_type is not None:
                        origin = get_origin(param_type)
                        if origin is Union:
                            # Extract the types from the Union
                            union_types = get_args(param_type)
                            logger.debug(f"Found Union type for skill '{skill_definition.id}' with types: {[t.__name__ if hasattr(t, '__name__') else str(t) for t in union_types]}")
                            # Check if any of the Union types are Pydantic models
                            pydantic_types = [t for t in union_types if inspect.isclass(t) and issubclass(t, PydanticBaseModel)]
                            if pydantic_types:
                                union_types = pydantic_types
                                break

                    # Check if it's a Pydantic BaseModel
                    if (inspect.isclass(param_type) and
                        issubclass(param_type, PydanticBaseModel)):
                        request_model = param_type
                        logger.debug(f"Found Pydantic request model '{param_type.__name__}' for skill '{skill_definition.id}'")
                        break

                if request_model or union_types:
                    # Remove internal metadata fields before instantiating Pydantic models.
                    # Most skills receive context through execute() kwargs; only models that
                    # explicitly declare underscore aliases, such as ai.ask's OpenAI-compatible
                    # request, should see these injected fields.
                    clean_request_body = _clean_request_body_for_pydantic_model(
                        request_body,
                        list(union_types) if union_types else [request_model],
                    )

                    # Instantiate the Pydantic model from request body
                    request_validated = False
                    try:
                        request_obj = None
                        validation_errors = []
                        
                        if union_types:
                            # Try each type in the Union until one succeeds
                            # Order matters: try types in the order they appear in the Union
                            for model_type in union_types:
                                try:
                                    logger.debug(f"Trying to instantiate {model_type.__name__} from request body for skill '{skill_definition.id}'")
                                    request_obj = model_type(**clean_request_body)
                                    logger.debug(f"Successfully instantiated {model_type.__name__} for skill '{skill_definition.id}'")
                                    break
                                except Exception as e:
                                    # Store the error but continue trying other types
                                    validation_errors.append(f"{model_type.__name__}: {str(e)}")
                                    logger.debug(f"Failed to instantiate {model_type.__name__}: {e}")
                                    continue
                            
                            if request_obj is None:
                                # None of the Union types matched
                                error_msg = f"Request body does not match any expected format. Tried: {', '.join([t.__name__ for t in union_types])}"
                                logger.error(f"{error_msg}. Errors: {'; '.join(validation_errors)}")
                                raise SkillRequestRejected(error_msg)
                        else:
                            # Single Pydantic model
                            logger.debug(f"Instantiating {request_model.__name__} from request body for skill '{skill_definition.id}'")
                            request_obj = request_model(**clean_request_body)
                        request_validated = True

                        # If execute() expects a list (requests), extract it from the Pydantic model
                        # Otherwise pass the Pydantic model directly
                        
                        # Filter skill_kwargs to only include arguments that the execute method actually accepts
                        # This avoids TypeErrors when passing extra context fields to skills that don't use them
                        # (e.g. TypeError: execute() got an unexpected keyword argument 'external_request')
                        import inspect
                        execute_params = inspect.signature(skill_instance.execute).parameters
                        supported_skill_kwargs = {
                            k: v for k, v in skill_kwargs.items() 
                            if k in execute_params or any(p.kind == inspect.Parameter.VAR_KEYWORD for p in execute_params.values())
                        }

                        if first_param and _is_list_annotation(first_param.annotation):
                            # Execute method expects a list - extract requests from Pydantic model
                            if hasattr(request_obj, 'requests'):
                                # Serialize typed Pydantic items to plain dicts so execute()
                                # can use .get() on each item regardless of whether the
                                # requests field uses List[Dict] or List[SomeModel].
                                raw_requests = request_obj.requests
                                serialized_requests = [
                                    r.model_dump() if hasattr(r, 'model_dump') else r
                                    for r in raw_requests
                                ]
                                response = await skill_instance.execute(serialized_requests, **supported_skill_kwargs)
                            else:
                                # Fallback: try to pass the model and let the skill handle it
                                response = await skill_instance.execute(request_obj, **supported_skill_kwargs)
                        else:
                            # Execute method expects the Pydantic model directly (or Union type)
                            response = await skill_instance.execute(request_obj, **supported_skill_kwargs)
                    except (RequiredRecoveryOutputError, ChatRecoveryProtocolError):
                        # Typed recovery rejections keep their status (e.g. the 409
                        # immutable-binding refusal) so callers can classify them.
                        raise
                    except HTTPException:
                        raise
                    except Exception as validation_error:
                        logger.error(f"Validation error for skill '{skill_definition.id}': {validation_error}", exc_info=True)
                        # Format Pydantic validation errors properly
                        if hasattr(validation_error, 'errors'):
                            # Pydantic ValidationError
                            error_details = validation_error.errors()
                        else:
                            error_details = [{"msg": str(validation_error)}]
                        if not request_validated:
                            raise SkillRequestRejected(error_details) from validation_error
                        raise HTTPException(
                            status_code=422,
                            detail=error_details
                        )
                else:
                    # No Pydantic model found - try unpacking as keyword arguments.
                    # Remove internal metadata fields, then merge public context kwargs below.
                    clean_request_body = {
                        k: v for k, v in request_body.items() 
                        if not k.startswith("_")
                    }
                    logger.info(
                        f"No Pydantic model found for skill '{skill_definition.id}', using kwargs. "
                        f"request_body keys: {list(request_body.keys())}, "
                        f"clean_request_body keys: {list(clean_request_body.keys())}"
                    )
                    
                    # Merge context fields into clean_request_body for non-Pydantic skills
                    # Filter skill_kwargs to only include arguments that the execute method actually accepts
                    import inspect
                    execute_params = inspect.signature(skill_instance.execute).parameters
                    supported_skill_kwargs = {
                        k: v for k, v in skill_kwargs.items() 
                        if k in execute_params or any(p.kind == inspect.Parameter.VAR_KEYWORD for p in execute_params.values())
                    }
                    
                    if self.id == "design" and skill_definition.id == "author":
                        clean_request_body.pop("design_source", None)
                    clean_request_body.update(supported_skill_kwargs)

                    # Auto-normalize: If the skill expects a 'requests' list parameter but the LLM
                    # sent flat args (e.g. {"prompt": "..."} instead of {"requests": [{"prompt": "..."}]}),
                    # wrap the flat args into a single-item requests array.
                    # This handles a common LLM mistake where it sends individual request fields directly
                    # instead of wrapping them in the required 'requests' array format.
                    if 'requests' not in clean_request_body and 'requests' in execute_params:
                        requests_param = execute_params['requests']
                        if (requests_param.default is inspect.Parameter.empty
                                and _is_list_annotation(requests_param.annotation)):
                            # Collect non-metadata fields that likely belong to a single request item
                            request_item_fields = {
                                k: v for k, v in clean_request_body.items()
                                if not k.startswith('_') and k not in (
                                    'user_id', 'external_request', 'chat_id', 'message_id', 'placeholder_embed_ids'
                                )
                            }
                            if request_item_fields:
                                logger.warning(
                                    f"Auto-normalizing flat args to 'requests' array for skill '{skill_definition.id}'. "
                                    f"LLM sent: {list(request_item_fields.keys())}. "
                                    f"Wrapping into: requests=[{{...}}]"
                                )
                                # Remove the item fields from clean_request_body and wrap them
                                for k in request_item_fields:
                                    clean_request_body.pop(k, None)
                                clean_request_body['requests'] = [request_item_fields]
                    
                    # Auto-unwrap: If the LLM wrapped flat args in a 'requests' array but the
                    # skill does NOT expect a 'requests' parameter (e.g. pdf.read expects file_path),
                    # flatten requests[0] into clean_request_body. This is the symmetric counterpart
                    # to the auto-wrap logic above — the LLM sometimes wraps flat-schema skill args
                    # in {"requests": [{"file_path": "..."}]} when the skill expects {"file_path": "..."}.
                    if 'requests' in clean_request_body and 'requests' not in execute_params:
                        requests_val = clean_request_body['requests']
                        if isinstance(requests_val, list) and len(requests_val) > 0 and isinstance(requests_val[0], dict):
                            flat_item = requests_val[0]
                            logger.warning(
                                f"Auto-unwrapping 'requests[0]' into flat args for skill '{skill_definition.id}'. "
                                f"LLM sent requests=[{{...}}] but skill expects flat kwargs. "
                                f"Flat keys: {list(flat_item.keys())}."
                            )
                            clean_request_body.pop('requests')
                            clean_request_body.update(flat_item)

                    # Validate that all required parameters are present before calling execute()
                    # This catches cases where the LLM hallucinated wrong parameter names
                    # (e.g. sending "reminder_text" instead of "prompt") and provides a clear error
                    missing_params = []
                    for param_name, param in execute_params.items():
                        if param_name == 'self':
                            continue
                        # Only check required parameters (no default, not **kwargs)
                        if (param.default is inspect.Parameter.empty 
                                and param.kind not in (inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD)):
                            if param_name not in clean_request_body:
                                missing_params.append(param_name)
                    
                    if missing_params:
                        logger.error(
                            f"Skill '{skill_definition.id}' is missing required parameters: {missing_params}. "
                            f"Received keys: {list(clean_request_body.keys())}. "
                            f"This is likely caused by the LLM sending incorrect parameter names."
                        )
                        raise HTTPException(
                            status_code=422,
                            detail=f"Missing required parameters for skill '{skill_definition.id}': {missing_params}. "
                                   f"Received: {[k for k in clean_request_body if not k.startswith('_')]}."
                        )
                    
                    response = await skill_instance.execute(**clean_request_body)

                # Ensure response is properly serialized before returning
                # If it's a Pydantic model, convert to dict to ensure proper JSON serialization
                # This fixes issues where FastAPI might not serialize the model correctly
                # CRITICAL: FastAPI's automatic Pydantic serialization can sometimes fail for complex models
                # Explicitly converting to dict ensures the response is properly serialized to JSON
                if isinstance(response, BaseModel):
                    response_dict = response.model_dump(exclude_none=False)
                    logger.debug(
                        f"Converting Pydantic response to dict for skill '{skill_definition.id}': "
                        f"keys={list(response_dict.keys())}, "
                        f"documentation_length={len(response_dict.get('documentation', '')) if isinstance(response_dict.get('documentation'), str) else 0}, "
                        f"documentation_type={type(response_dict.get('documentation')).__name__}"
                    )
                    return response_dict
                
                return response
            else:
                raise HTTPException(status_code=500, detail=f"Skill '{skill_definition.id}' is not executable.")
        except RateLimitScheduledException as rate_limit_e:
            # Rate limit hit - task was scheduled via Celery
            # Return task_id response so client knows to wait for followup
            logger.info(
                f"Skill '{skill_definition.id}' execution scheduled via Celery due to rate limit. "
                f"Task ID: {rate_limit_e.task_id}, Wait time: {rate_limit_e.wait_time:.2f}s"
            )
            return {
                "task_id": rate_limit_e.task_id,
                "status": "scheduled",
                "message": "Request scheduled due to rate limit. I'll let you know once completed.",
                "wait_time_seconds": rate_limit_e.wait_time
            }
        except (RequiredRecoveryOutputError, ChatRecoveryProtocolError):
            raise
        except HTTPException:
            raise
        except Exception as exec_e:
            logger.error(f"Error executing skill '{skill_definition.id}': {exec_e}", exc_info=True)
            raise HTTPException(status_code=500, detail=f"Error executing skill '{skill_definition.id}': {str(exec_e)}")

    async def _make_internal_api_request(
        self,
        method: str,
        endpoint: str,
        payload: Optional[Dict[str, Any]] = None,
        params: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        headers = {"Content-Type": "application/json"}
        if INTERNAL_API_SHARED_TOKEN:
            headers["X-Internal-Service-Token"] = INTERNAL_API_SHARED_TOKEN
        else:
            logger.warning("INTERNAL_API_SHARED_TOKEN not set. Internal API calls will be unauthenticated.")
        
        url = f"{INTERNAL_API_BASE_URL.rstrip('/')}/{endpoint.lstrip('/')}"

        async with httpx.AsyncClient(timeout=INTERNAL_API_TIMEOUT) as client:
            try:
                response = await client.request(method, url, json=payload, params=params, headers=headers)
                response.raise_for_status()
                return response.json()
            except httpx.HTTPStatusError as e:
                raise HTTPException(status_code=e.response.status_code, detail=f"Internal API error: {e.response.text}")
            except httpx.RequestError as e:
                raise HTTPException(status_code=503, detail=f"Service unavailable: {str(e)}")
            except Exception as e:
                raise HTTPException(status_code=500, detail=f"Unexpected internal error: {str(e)}")

    def _initialize_celery_producer(self) -> Celery:
        """
        Initialize Celery producer for dispatching tasks.
        Uses DRAGONFLY_PASSWORD from environment, matching celery_config.py pattern.
        Declares queues to match worker configuration so tasks can be routed correctly.
        """
        # Get Redis password from environment variable and ensure it's URL-encoded
        raw_password = os.getenv('DRAGONFLY_PASSWORD')
        encoded_password = quote(raw_password) if raw_password else ''
        
        # Build broker URL with proper authentication, matching celery_config.py
        broker_url = os.getenv('CELERY_BROKER_URL', f'redis://default:{encoded_password}@cache:6379/0')
        
        logger.debug(f"Initializing Celery producer for app '{self.app_id}' with broker URL: redis://default:***@cache:6379/0")
        
        producer = Celery(f'{self.app_id}_producer', broker=broker_url)
        
        # Declare queues that match the worker configuration
        # This ensures tasks sent with explicit queue names can be routed correctly
        # Queues must match those declared in celery_config.py
        app_queues = (
            Queue('app_ai', exchange='app_ai', routing_key='app_ai'),
            Queue('app_web', exchange='app_web', routing_key='app_web'),
        )
        
        producer.conf.update(
            task_serializer='json',
            accept_content=['json'],
            timezone='UTC',
            enable_utc=True,
            task_queues=app_queues,  # Declare queues so send_task with queue parameter works
        )
        
        return producer

    def _register_default_routes(self):
        @self.fastapi_app.get("/metadata", tags=["App Info"], response_model=AppYAML)
        async def get_app_metadata():
            # Debug logging to help diagnose metadata endpoint issues
            logger.info(f"Metadata endpoint called for app '{self.app_id}'. is_valid={self.is_valid}, app_config={'exists' if self.app_config else 'None'}")
            if not self.is_valid:
                logger.error(f"Metadata endpoint failed: is_valid is False for app '{self.app_id}'")
                raise HTTPException(status_code=500, detail="App configuration is not loaded or invalid.")
            if not self.app_config:
                logger.error(f"Metadata endpoint failed: app_config is None for app '{self.app_id}'")
                raise HTTPException(status_code=500, detail="App configuration is not loaded or invalid.")
            try:
                # Try to return the config - if serialization fails, we'll catch it
                return self.app_config
            except Exception as e:
                logger.error(f"Metadata endpoint serialization error for app '{self.app_id}': {e}", exc_info=True)
                raise HTTPException(status_code=500, detail=f"Error serializing app configuration: {str(e)}")

        @self.fastapi_app.get("/health", tags=["App Info"])
        async def health_check():
            result = {
                "status": "ok",
                "app_id": self.id,
                "name_translation_key": self.name_translation_key,
            }
            # Include per-skill provider info if app config is loaded
            if self.app_config and self.app_config.skills:
                skills_status = []
                for skill in self.app_config.skills:
                    if not skill.class_path:
                        continue
                    skill_info = {
                        "id": skill.id,
                        "providers": [],
                    }
                    if skill.providers:
                        for prov in skill.providers:
                            skill_info["providers"].append({
                                "name": prov.name,
                                "no_api_key": prov.no_api_key,
                            })
                    skills_status.append(skill_info)
                result["skills"] = skills_status
            return result

    async def get_user_credits(self, user_id: str) -> int:
        """
        Fetch the current credit balance for a user via the internal API.

        Used for pre-flight checks before expensive operations (e.g., transcription).
        Returns 0 on any failure (cache miss, network error) — callers must treat
        0 as "unknown" and only block when explicitly < minimum required.

        Args:
            user_id: The authenticated user's ID.

        Returns:
            Current credit balance as an integer (0 if unknown).
        """
        try:
            response = await self._make_internal_api_request(
                "GET",
                "/internal/billing/balance",
                params={"user_id": user_id}
            )
            credits = response.get("credits", 0)
            return int(credits) if isinstance(credits, (int, float)) else 0
        except Exception as e:
            logger.warning(f"[BaseApp] Could not fetch credit balance for user {user_id} (non-fatal): {e}")
            return 0

    async def charge_user_credits(
        self,
        user_id: str,
        user_id_hash: str,
        credits_to_charge: int,
        skill_id: str,
        app_id: str,
        idempotency_key: str,
        usage_details: Optional[Dict[str, Any]] = None,
        api_key_hash: Optional[str] = None,
        device_hash: Optional[str] = None,
    ) -> Dict[str, Any]:
        if not self.is_valid:
            raise HTTPException(status_code=500, detail="App is not properly configured to charge credits.")

        if credits_to_charge <= 0:
            return {"status": "skipped", "reason": "Non-positive credits"}

        charge_payload = {
            "user_id": user_id,
            "user_id_hash": user_id_hash,
            "credits": credits_to_charge,
            "skill_id": skill_id,
            "app_id": app_id,
            "idempotency_key": idempotency_key,
            "usage_details": usage_details or {}
        }
        if api_key_hash:
            charge_payload["api_key_hash"] = api_key_hash
        if device_hash:
            charge_payload["device_hash"] = device_hash
        
        logger.info(f"Requesting credit charge for user {user_id}: {credits_to_charge} credits for skill {skill_id} in app {app_id}.")
        try:
            response = await self._make_internal_api_request(
                "POST",
                "/internal/billing/charge",
                payload=charge_payload
            )
            return response
        except HTTPException as e:
            logger.error(f"Failed to charge credits for user {user_id} via internal API: {e.detail}", exc_info=True)
            raise e
        except Exception as e:
            logger.error(f"Unexpected error during credit charge request for user {user_id}: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail=f"Unexpected error during credit charge: {str(e)}")

    def _load_and_validate_app_yml(self):
        # Two sources for the raw config:
        #   1. preloaded dict (in-process discovery already parsed + filtered the YAML)
        #   2. on-disk app.yml file (legacy path used by standalone containers)
        if self._preloaded_config_dict is not None:
            raw_config = self._preloaded_config_dict
        else:
            if not os.path.exists(self.app_yml_path):
                logger.error(f"App configuration file not found: {self.app_yml_path}")
                return
            try:
                with open(self.app_yml_path, 'r') as f:
                    raw_config = yaml.safe_load(f)
            except Exception as e:
                logger.error(f"Error reading app configuration from {self.app_yml_path}: {e}", exc_info=True)
                self.is_valid = False
                return

        try:
            if not raw_config:
                logger.error(f"App configuration is empty for app '{self.app_id}' (path: {self.app_yml_path})")
                return

            def _strip_trailing_whitespace(data: Any) -> Any:
                if isinstance(data, dict):
                    return {k: _strip_trailing_whitespace(v) for k, v in data.items()}
                elif isinstance(data, list):
                    return [_strip_trailing_whitespace(item) for item in data]
                elif isinstance(data, str):
                    return data.rstrip()
                return data

            processed_config = _strip_trailing_whitespace(raw_config)
            self.app_config = AppYAML(**processed_config)
            self.is_valid = True
            if not self._lazy_skill_classes:
                self._validate_skill_class_paths()

        except Exception as e:
            logger.error(f"Error validating app configuration from {self.app_yml_path}: {e}", exc_info=True)
            self.is_valid = False

    def _validate_skill_class_paths(self):
        if not self.app_config or not self.is_valid:
            return

        all_paths_valid = True
        for skill_def in self.app_config.skills:
            if not skill_def.class_path:
                logger.debug(f"Skill '{skill_def.id}' has no class_path, skipping class path validation")
                continue
            try:
                module_path, class_name = skill_def.class_path.strip().rsplit('.', 1)
                # Normalize legacy relative class_paths (e.g. 'ai.skills.ask_skill') to the
                # in-process layout where apps live at /app/backend/apps/<name>/. See the
                # equivalent fallback in _resolve_skill_classes for context.
                if not module_path.startswith('backend.'):
                    module_path = f"backend.apps.{module_path}"
                module = importlib.import_module(module_path)
                if not hasattr(module, class_name):
                    logger.warning(f"Skill '{skill_def.id}' class_path '{skill_def.class_path}' - class '{class_name}' not found in module '{module_path}'")
                    all_paths_valid = False
            except Exception as e:
                logger.warning(f"Skill '{skill_def.id}' class_path '{skill_def.class_path}' failed to import: {e}")
                all_paths_valid = False

        if all_paths_valid is False:
            # Don't set is_valid=False on import failures — they're logged loudly enough
            # by _resolve_skill_classes and shouldn't prevent the rest of the app from loading.
            # The failing skills simply won't be in self.skill_classes and will return 404.
            logger.warning(f"App '{self.app_id}' has one or more skill class_path validation issues — see warnings above")

    @property
    def id(self) -> Optional[str]:
        return self.app_id

    @property
    def name_translation_key(self) -> Optional[str]:
        return self.app_config.name_translation_key if self.app_config else None

    @property
    def description(self) -> Optional[str]:
        """Resolve description from description_translation_key.
        
        Since we removed backwards compatibility, description_translation_key is required.
        This property resolves the translation key to the actual translated string.
        """
        if not self.app_config or not self.app_config.description_translation_key:
            return None
        
        # Resolve the translation key to get the actual description string
        translation_key = self.app_config.description_translation_key
        # Normalize translation key: ensure it has "apps." prefix if needed
        if not translation_key.startswith("apps."):
            translation_key = f"apps.{translation_key}"
        
        return self._resolve_translation_key(translation_key)

    @property
    def skills(self) -> List[AppSkillDefinition]:
        return self.app_config.skills if self.app_config else []

    @property
    def focuses(self) -> List[AppFocusDefinition]:
        return self.app_config.focuses if self.app_config else []
    
    @property
    def focus_modes(self) -> List[AppFocusDefinition]:
        return self.focuses

    def get_skill_by_id(self, skill_id: str) -> Optional[AppSkillDefinition]:
        for skill in self.skills:
            if skill.id == skill_id:
                return skill
        return None

    def get_focus_by_id(self, focus_id: str) -> Optional[AppFocusDefinition]:
        for focus in self.focuses:
            if focus.id == focus_id:
                return focus
        return None
    
    def _resolve_translation_key(self, translation_key: str, lang: str = "en") -> str:
        """
        Resolve a translation key to its translated string value.
        
        Args:
            translation_key: The translation key (e.g., "app_translations.web.skills.search.name")
            lang: Language code (default: "en")
            
        Returns:
            Translated string, or the translation key itself if translation service is unavailable or key not found
        """
        if not self.translation_service:
            logger.warning(f"Translation service not available, returning key as-is: {translation_key}")
            return translation_key
        
        try:
            translated = self.translation_service.get_nested_translation(translation_key, lang=lang)
            return translated
        except Exception as e:
            logger.warning(f"Failed to resolve translation key '{translation_key}': {e}. Returning key as-is.")
            return translation_key

if __name__ == '__main__':
    import asyncio

    async def run_test_app():
        # Dummy app setup for testing
        pass

    if __name__ == '__main__':
        logging.basicConfig(level=logging.INFO)
        asyncio.run(run_test_app())
