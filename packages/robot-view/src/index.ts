export { PibRobotView, registerPibRobotView } from './element/PibRobotView.js';

// A host that only wants the element writes `import '@pib/robot-view'`. Registering on
// import keeps that working, guarded so a server-side render or a second import is inert.
import { registerPibRobotView as register } from './element/PibRobotView.js';
if (typeof customElements !== 'undefined' && !customElements.get('pib-robot-view')) {
  register();
}
export type {
  RobotModel,
  ModelJoint,
  ModelLink,
  ReadyDetail,
  JointChangeDetail,
  SelectionChangeDetail,
  ErrorDetail,
  ViewerMode,
  JointChangeSource,
  MotorLimitMap,
  MotorLimitDeg,
  CommandRequestDetail,
  CommandRejectedDetail,
  CommandAcceptedDetail,
  EStopDetail,
  PoseChangeDetail,
  PosePoint,
  RobotPose,
  ArmSide,
} from './types.js';
export {
  motorLimitsProvided,
  validateDrivenValue,
  buildCommandFromPending,
  buildNativeCommandFromPending,
  CommandSendScheduler,
} from './joints/commandPath.js';
export {
  rpyQuat,
  uiRange,
  fromUi,
  toUi,
  formatJointLabel,
  applyJointValue,
} from './joints/math.js';
export {
  loadMapping,
  validateMapping,
  canCommand,
  modelRadToMotorCentideg,
  motorCentidegToModelRad,
  mappingByUrdfJoint,
  jointClassLabel,
  PIB5ADVANCED_MOTORS,
  expectedLimitsRad,
} from './joints/mapping.js';
export type {
  JointMappingDocument,
  JointMappingEntry,
  JointClass,
  ValidationResult,
  LoadMappingResult,
} from './joints/mapping.js';
export type { JointStateSample } from './joints/liveState.js';
export type {
  ModelConsistencyResult,
  RobotModelManifest,
} from './model/modelConsistency.js';
export {
  computeModelConsistency,
  drivenMotorsFromMapping,
  fetchModelManifest,
  formatMotorSetMismatch,
} from './model/modelConsistency.js';
export {
  sampleToModelJoints,
  resolveJointStateMap,
  mappingByMotor,
  LiveJointInterpolator,
} from './joints/liveState.js';
export {
  BASE_LINK,
  TCP_LINK_LEFT,
  TCP_LINK_RIGHT,
  alignModelToBaseFrame,
  formatPoseMmMetres,
} from './scene/baseFrame.js';
export type { BaseFrameContext } from './scene/baseFrame.js';
export {
  applyModelJointRadians,
  buildViewerFkContext,
  computeHandMmInBaseFrame,
  computePoseInBaseFrame,
} from './model/viewerFk.js';
