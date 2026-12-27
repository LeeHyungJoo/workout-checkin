package kr.oww.workout;
public class ReleaseVersionTest {
 public static void main(String[] args) {
  if(ReleaseVersion.compare("v0.2.2","0.2.1")<=0)throw new AssertionError("newer");
  if(ReleaseVersion.compare("v0.2.1","0.2.1")!=0)throw new AssertionError("equal");
  if(ReleaseVersion.compare("v0.2.0","0.2.1")>=0)throw new AssertionError("older");
  if(ReleaseVersion.compare("v0.10.0","0.9.9")<=0)throw new AssertionError("numeric");
  if(ReleaseVersion.compare("v1.0.0","0.99.99")<=0)throw new AssertionError("major");
  try {ReleaseVersion.compare("v0.2.2-beta","0.2.1");throw new AssertionError("prerelease");}
  catch(IllegalArgumentException expected){}
  System.out.println("PASS: newer/equal/older, numeric version parts, invalid and prerelease rejection");
 }
}
